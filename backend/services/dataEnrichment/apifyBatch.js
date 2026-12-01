/**
 * Apify enrichment batch + in-flight dedupe (M13.2.3).
 * Prefetches unique profile/company identities in chunks so N duplicates
 * share one Actor run; unique URLs share ceil(N/chunk) runs instead of N.
 */

const { PROFILE_ACTOR, COMPANY_ACTOR } = require("./apifyActors");
const { runEnrichmentActor } = require("./apifyRunner");
const { getCachedDurable, setCachedDurable } = require("./durableCache");

const DEFAULT_PROFILE_CHUNK = 10;
const DEFAULT_COMPANY_CHUNK = 10;

const normKey = (value) => String(value || "").trim().toLowerCase().replace(/\/$/, "");

const chunkArray = (arr, size) => {
  const out = [];
  const n = Math.max(1, Number(size) || 10);
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

const pickProfileRow = (items, requestedUrl) => {
  const list = Array.isArray(items) ? items : [];
  const req = normKey(requestedUrl);
  const pubWanted = req.includes("/in/")
    ? req.split("/in/")[1]?.split(/[?#/]/)[0]
    : "";
  // Prefer strict identity match — never fall back to an unrelated multi-row result.
  const matched = list.find((r) => {
    if (!r || typeof r !== "object") return false;
    const url = normKey(r.url || r.linkedinUrl || r.profileUrl || "");
    const pub = String(r.publicIdentifier || "").toLowerCase();
    if (pubWanted && pub && pub === pubWanted) return true;
    if (
      url &&
      req &&
      pubWanted &&
      (url.includes(`/in/${pubWanted}`) || (pub && req.includes(pub)))
    ) {
      return true;
    }
    if (
      url &&
      req &&
      (url === req || url.replace(/\/$/, "") === req.replace(/\/$/, ""))
    ) {
      return true;
    }
    return false;
  });
  if (matched) return matched;
  // Single-result responses often omit mirrored URL fields. Accept only when
  // there is exactly one profile-like row AND it does not contradict the
  // requested public identifier.
  if (list.length === 1) {
    const only = list[0];
    if (!only || typeof only !== "object") return null;
    const pub = String(only.publicIdentifier || "").toLowerCase();
    const url = normKey(only.url || only.linkedinUrl || only.profileUrl || "");
    if (pubWanted && pub && pub !== pubWanted) return null;
    if (pubWanted && url && !url.includes(`/in/${pubWanted}`)) return null;
    if (
      only.source === "profile-detail" ||
      only.headline != null ||
      only.publicIdentifier ||
      only.profileId ||
      only.firstName ||
      only.lastName
    ) {
      return only;
    }
  }
  return null;
};

const createApifyLookupSession = ({
  credential = null,
  workspaceId = null,
  cacheTtlMs,
  allowLive = false,
  fetchImpl = null,
  profileDepth = "basic",
  remainingChargeUsd = null,
  signal = null,
  profileChunkSize = DEFAULT_PROFILE_CHUNK,
  companyChunkSize = DEFAULT_COMPANY_CHUNK,
} = {}) => {
  const depth =
    String(profileDepth || "basic").toLowerCase() === "full" ? "full" : "basic";
  const profileInflight = new Map();
  const companyInflight = new Map();
  /** URLs already attempted in a batch prefetch — do not start another Actor per item. */
  const profileBatchAttempted = new Set();
  const companyBatchAttempted = new Set();
  let actorRuns = 0;
  let cacheHits = 0;
  let estimatedChargeUsd = 0;
  let budget =
    remainingChargeUsd != null && Number.isFinite(Number(remainingChargeUsd))
      ? Number(remainingChargeUsd)
      : null;

  const profileKeyParts = (url) => ({
    workspaceId,
    provider: "apify",
    kind: "profile",
    identityKey: url,
    fieldsKey: `depth:${depth}`,
  });

  const companyKeyParts = (identityKey) => ({
    workspaceId,
    provider: "apify",
    kind: "company",
    identityKey,
    fieldsKey: "firmographics",
  });

  const getCachedProfile = async (url) => {
    const cached = await getCachedDurable(profileKeyParts(url));
    if (cached) cacheHits += 1;
    return cached;
  };

  const getCachedCompany = async (identityKey) => {
    const cached = await getCachedDurable(companyKeyParts(identityKey));
    if (cached) cacheHits += 1;
    return cached;
  };

  /**
   * Warm durable cache for unique profile URLs with one Actor run per chunk.
   * Returns { actorRuns, urlsFetched, urlsCached }.
   */
  const prefetchProfiles = async (urls = []) => {
    const unique = [
      ...new Set(
        (Array.isArray(urls) ? urls : [])
          .map((u) => String(u || "").trim())
          .filter(Boolean)
      ),
    ];
    const need = [];
    for (const url of unique) {
      const cached = await getCachedDurable(profileKeyParts(url));
      if (cached) cacheHits += 1;
      else need.push(url);
    }
    if (!need.length || !allowLive || !credential) {
      return {
        actorRuns: 0,
        urlsRequested: unique.length,
        urlsNeedingFetch: need.length,
        urlsCached: unique.length - need.length,
      };
    }

    let runs = 0;
    for (const chunk of chunkArray(need, profileChunkSize)) {
      if (signal?.aborted) break;
      const per =
        depth === "full"
          ? PROFILE_ACTOR.events.profileFullUsd
          : PROFILE_ACTOR.events.profileBasicUsd;
      const charge =
        PROFILE_ACTOR.events.actorStartUsd + per * Math.max(1, chunk.length);
      if (budget != null && budget < charge) break;
      actorRuns += 1;
      runs += 1;
      estimatedChargeUsd += charge;
      if (budget != null) budget = Math.max(0, budget - charge);
      const collected = await runEnrichmentActor({
        credential,
        actorId: PROFILE_ACTOR.id,
        input: {
          mode: PROFILE_ACTOR.modes.profileDetail,
          profileUrls: chunk,
          profileDepth: depth,
          maxPosts: 1,
        },
        maxItems: Math.max(3, chunk.length * 3),
        maxTotalChargeUsd: budget != null ? budget + charge : charge * 2,
        memoryMbytes: 1024,
        fetchImpl,
        signal,
      });
      for (const url of chunk) {
        profileBatchAttempted.add(url);
        const row = pickProfileRow(collected.items, url);
        if (row) await setCachedDurable(profileKeyParts(url), row, cacheTtlMs);
      }
    }
    return {
      actorRuns: runs,
      urlsRequested: unique.length,
      urlsNeedingFetch: need.length,
      urlsCached: unique.length - need.length,
    };
  };

  const prefetchCompanies = async (identityKeys = []) => {
    if (!COMPANY_ACTOR.implemented) {
      return { actorRuns: 0, urlsRequested: 0, urlsNeedingFetch: 0, urlsCached: 0 };
    }
    const unique = [
      ...new Set(
        (Array.isArray(identityKeys) ? identityKeys : [])
          .map((u) => String(u || "").trim())
          .filter(Boolean)
      ),
    ];
    const need = [];
    for (const key of unique) {
      const cached = await getCachedDurable(companyKeyParts(key));
      if (cached) cacheHits += 1;
      else need.push(key);
    }
    if (!need.length || !allowLive || !credential) {
      return {
        actorRuns: 0,
        urlsRequested: unique.length,
        urlsNeedingFetch: need.length,
        urlsCached: unique.length - need.length,
      };
    }

    let runs = 0;
    for (const chunk of chunkArray(need, companyChunkSize)) {
      if (signal?.aborted) break;
      const charge =
        COMPANY_ACTOR.actorStartUsd +
        COMPANY_ACTOR.approxPerCompanyUsd * Math.max(1, chunk.length);
      if (budget != null && budget < charge) break;
      actorRuns += 1;
      runs += 1;
      estimatedChargeUsd += charge;
      if (budget != null) budget = Math.max(0, budget - charge);
      const collected = await runEnrichmentActor({
        credential,
        actorId: COMPANY_ACTOR.id,
        input: {
          companies: chunk,
          maxItems: chunk.length,
          speedMode: "turbo",
        },
        maxItems: Math.max(3, chunk.length * 2),
        maxTotalChargeUsd: budget != null ? budget + charge : charge * 3,
        memoryMbytes: 1024,
        fetchImpl,
        signal,
      });
      const items = collected.items || [];
      for (let i = 0; i < chunk.length; i += 1) {
        const key = chunk[i];
        companyBatchAttempted.add(key);
        const row =
          items.find((r) => {
            const url = normKey(r?.linkedinUrl || r?.url || "");
            return url && (url === normKey(key) || url.includes(normKey(key)));
          }) || items[i] || null;
        if (row) await setCachedDurable(companyKeyParts(key), row, cacheTtlMs);
      }
    }
    return {
      actorRuns: runs,
      urlsRequested: unique.length,
      urlsNeedingFetch: need.length,
      urlsCached: unique.length - need.length,
    };
  };

  /**
   * Shared get: durable cache first, then single-URL Actor with inflight dedupe.
   * After prefetchProfiles, live path should usually hit cache.
   * Never start a second Actor for a URL already covered by batch prefetch.
   */
  const getProfile = async (url, { fixtureProfile = null } = {}) => {
    const key = String(url || "").trim();
    if (!key) return null;
    if (profileInflight.has(key)) return profileInflight.get(key);
    const work = (async () => {
      const cached = await getCachedProfile(key);
      if (cached) return cached;
      if (fixtureProfile) {
        await setCachedDurable(profileKeyParts(key), fixtureProfile, cacheTtlMs);
        return fixtureProfile;
      }
      // Batch already attempted this identity — avoid duplicate paid Actor runs.
      if (profileBatchAttempted.has(key)) return null;
      if (!allowLive || !credential) return null;
      const per =
        depth === "full"
          ? PROFILE_ACTOR.events.profileFullUsd
          : PROFILE_ACTOR.events.profileBasicUsd;
      const charge = PROFILE_ACTOR.events.actorStartUsd + per;
      if (budget != null && budget < charge) return null;
      actorRuns += 1;
      estimatedChargeUsd += charge;
      if (budget != null) budget = Math.max(0, budget - charge);
      const collected = await runEnrichmentActor({
        credential,
        actorId: PROFILE_ACTOR.id,
        input: {
          mode: PROFILE_ACTOR.modes.profileDetail,
          profileUrls: [key],
          profileDepth: depth,
          maxPosts: 1,
        },
        maxItems: 3,
        maxTotalChargeUsd: budget != null ? budget + charge : charge * 2,
        memoryMbytes: 1024,
        fetchImpl,
        signal,
      });
      const profile = pickProfileRow(collected.items, key);
      if (profile) await setCachedDurable(profileKeyParts(key), profile, cacheTtlMs);
      return profile;
    })().finally(() => {
      profileInflight.delete(key);
    });
    profileInflight.set(key, work);
    return work;
  };

  const getCompany = async (identityKey, { fixtureCompany = null } = {}) => {
    const key = String(identityKey || "").trim();
    if (!key) return null;
    if (!COMPANY_ACTOR.implemented) return null;
    if (companyInflight.has(key)) return companyInflight.get(key);
    const work = (async () => {
      const cached = await getCachedCompany(key);
      if (cached) return cached;
      if (fixtureCompany) {
        await setCachedDurable(companyKeyParts(key), fixtureCompany, cacheTtlMs);
        return fixtureCompany;
      }
      if (companyBatchAttempted.has(key)) return null;
      if (!allowLive || !credential) return null;
      const charge =
        COMPANY_ACTOR.actorStartUsd + COMPANY_ACTOR.approxPerCompanyUsd;
      if (budget != null && budget < charge) return null;
      actorRuns += 1;
      estimatedChargeUsd += charge;
      if (budget != null) budget = Math.max(0, budget - charge);
      const collected = await runEnrichmentActor({
        credential,
        actorId: COMPANY_ACTOR.id,
        input: { companies: [key], maxItems: 1, speedMode: "turbo" },
        maxItems: 3,
        maxTotalChargeUsd: budget != null ? budget + charge : charge * 3,
        memoryMbytes: 1024,
        fetchImpl,
        signal,
      });
      const company = collected.items?.[0] || null;
      if (company) await setCachedDurable(companyKeyParts(key), company, cacheTtlMs);
      return company;
    })().finally(() => {
      companyInflight.delete(key);
    });
    companyInflight.set(key, work);
    return work;
  };

  const stats = () => ({
    actorRuns,
    cacheHits,
    estimatedChargeUsd,
    remainingChargeUsd: budget,
  });

  return {
    prefetchProfiles,
    prefetchCompanies,
    getProfile,
    getCompany,
    stats,
    depth,
  };
};

module.exports = {
  createApifyLookupSession,
  chunkArray,
  pickProfileRow,
  DEFAULT_PROFILE_CHUNK,
  DEFAULT_COMPANY_CHUNK,
};
