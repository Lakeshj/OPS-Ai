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

const normKey = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\/$/, "")
    .replace(/^https?:\/\/(www\.)?/, "https://")
    .replace(/[?#].*$/, "");

const publicIdFromUrl = (url) => {
  const key = normKey(url);
  if (!key.includes("/in/")) return "";
  return key.split("/in/")[1]?.split(/[?#/]/)[0] || "";
};

const chunkArray = (arr, size) => {
  const out = [];
  const n = Math.max(1, Number(size) || 10);
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

const isProfileLikeRow = (row) =>
  Boolean(
    row &&
      typeof row === "object" &&
      (row.source === "profile-detail" ||
        row.headline != null ||
        row.publicIdentifier ||
        row.profileId ||
        row.firstName ||
        row.lastName ||
        row.url ||
        row.linkedinUrl ||
        row.profileUrl)
  );

const rowContradictsPublicId = (row, pubWanted) => {
  if (!pubWanted || !row || typeof row !== "object") return false;
  const pub = String(row.publicIdentifier || "").toLowerCase();
  const url = normKey(row.url || row.linkedinUrl || row.profileUrl || "");
  if (pub && pub !== pubWanted) return true;
  if (url && url.includes("/in/") && !url.includes(`/in/${pubWanted}`)) {
    return true;
  }
  return false;
};

const pickProfileRow = (items, requestedUrl) => {
  const list = Array.isArray(items) ? items : [];
  const req = normKey(requestedUrl);
  const pubWanted = publicIdFromUrl(req);
  // Prefer strict identity match — never fall back to an unrelated multi-row result.
  const matched = list.find((r) => {
    if (!r || typeof r !== "object") return false;
    const url = normKey(
      r.url || r.linkedinUrl || r.profileUrl || r.inputUrl || r.requestedUrl || ""
    );
    const pub = String(r.publicIdentifier || r.vanityName || "").toLowerCase();
    if (pubWanted && pub && pub === pubWanted) return true;
    if (
      url &&
      req &&
      pubWanted &&
      (url.includes(`/in/${pubWanted}`) || (pub && req.includes(pub)))
    ) {
      return true;
    }
    if (url && req && (url === req || publicIdFromUrl(url) === pubWanted)) {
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
    if (!isProfileLikeRow(only)) return null;
    if (rowContradictsPublicId(only, pubWanted)) return null;
    return only;
  }
  return null;
};

/**
 * Index-aligned matching is intentionally NOT used in production.
 * Scrapeforge / company Actors do not guarantee positional correspondence when
 * rows are missing, errored, or reordered. Kept only for explicit offline tests
 * that prove shuffled/unrelated rows must not be accepted by index.
 */
const pickProfileRowAtIndex = () => null;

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
        runsMeta: [],
        lastRun: null,
      };
    }

    let runs = 0;
    const profileRunsMeta = [];
    let lastProfileRun = null;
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
      const items = collected.items || [];
      let matched = 0;
      for (let i = 0; i < chunk.length; i += 1) {
        const url = chunk[i];
        // Always mark after the batch Actor covered this identity so getProfile
        // cannot start a duplicate paid run (budget-safe). Strict identity only —
        // never match solely by array index.
        profileBatchAttempted.add(url);
        const row = pickProfileRow(items, url);
        if (row) {
          matched += 1;
          await setCachedDurable(profileKeyParts(url), row, cacheTtlMs);
        }
      }
      lastProfileRun = {
        actorRunId: collected.runId || null,
        datasetId: collected.datasetId || null,
        status: collected.status || null,
        itemCount: items.length,
        requestedCount: chunk.length,
        matchedCount: matched,
        sampleKeys:
          items[0] && typeof items[0] === "object"
            ? Object.keys(items[0]).slice(0, 20)
            : [],
      };
      profileRunsMeta.push(lastProfileRun);
    }
    return {
      actorRuns: runs,
      urlsRequested: unique.length,
      urlsNeedingFetch: need.length,
      urlsCached: unique.length - need.length,
      runsMeta: profileRunsMeta,
      lastRun: lastProfileRun,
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
        runsMeta: [],
        lastRun: null,
      };
    }

    let runs = 0;
    const companyRunsMeta = [];
    let lastCompanyRun = null;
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
      let matched = 0;
      for (let i = 0; i < chunk.length; i += 1) {
        const key = chunk[i];
        // Always mark — prevent duplicate company Actor charges on miss.
        companyBatchAttempted.add(key);
        const want = normKey(key);
        const row =
          items.find((r) => {
            if (!r || typeof r !== "object") return false;
            const url = normKey(r.linkedinUrl || r.url || "");
            if (!url || !want) return false;
            return (
              url === want ||
              url.includes(want) ||
              want.includes(url) ||
              publicIdFromUrl(url) === publicIdFromUrl(want)
            );
          }) || null;
        if (row) {
          matched += 1;
          await setCachedDurable(companyKeyParts(key), row, cacheTtlMs);
        }
      }
      lastCompanyRun = {
        actorRunId: collected.runId || null,
        datasetId: collected.datasetId || null,
        status: collected.status || null,
        itemCount: items.length,
        requestedCount: chunk.length,
        matchedCount: matched,
        sampleKeys:
          items[0] && typeof items[0] === "object"
            ? Object.keys(items[0]).slice(0, 20)
            : [],
      };
      companyRunsMeta.push(lastCompanyRun);
    }
    return {
      actorRuns: runs,
      urlsRequested: unique.length,
      urlsNeedingFetch: need.length,
      urlsCached: unique.length - need.length,
      runsMeta: companyRunsMeta,
      lastRun: lastCompanyRun,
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
  pickProfileRowAtIndex,
  normKey,
  publicIdFromUrl,
  DEFAULT_PROFILE_CHUNK,
  DEFAULT_COMPANY_CHUNK,
};
