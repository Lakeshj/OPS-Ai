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
/** Temporary cooldown after company Actor FAILED/empty — avoid immediate re-bill. */
const COMPANY_MISS_TTL_MS = 6 * 60 * 60 * 1000;

const isCompanyMissMarker = (row) =>
  Boolean(row && typeof row === "object" && row.__opsaiCompanyMiss === true);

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

/** Normalize company LinkedIn URLs (strip /about /posts trailing path noise). */
const normCompanyKey = (value) =>
  normKey(value).replace(
    /\/(posts|about|people|jobs|life|insights|videos|admin)\/?$/i,
    ""
  );

const companySlugFromUrl = (url) => {
  const key = normCompanyKey(url);
  if (!key.includes("/company/")) return "";
  return key.split("/company/")[1]?.split(/[?#/]/)[0] || "";
};

/**
 * Strict company identity match. Never treats empty slugs as equal.
 * Never matches by array index. Rejects conflicting identities.
 */
const companyIdentitiesMatch = (requestedKey, row) => {
  if (!row || typeof row !== "object") return false;
  const want = String(requestedKey || "").trim();
  if (!want) return false;

  const wantCompany = normCompanyKey(want);
  const wantSlug = companySlugFromUrl(wantCompany);
  const rowUrl = normCompanyKey(
    row.linkedinUrl || row.url || row.companyUrl || row.companyLinkedInUrl || ""
  );
  const rowSlug =
    companySlugFromUrl(rowUrl) ||
    String(row.universalName || row.vanityName || "")
      .trim()
      .toLowerCase();
  const rowId = String(row.companyId || row.id || "").trim();

  // LinkedIn company URL / slug
  if (wantSlug && rowSlug && wantSlug === rowSlug) return true;
  if (wantSlug && rowUrl && rowUrl.includes(`/company/${wantSlug}`)) return true;
  if (wantCompany && rowUrl && wantCompany === rowUrl) return true;

  // Stable provider company id only when requested key is that id
  if (rowId && want === rowId) return true;

  // Domain / website request (non-LinkedIn identity keys)
  const wantIsLinkedIn = /linkedin\.com/i.test(want);
  if (!wantIsLinkedIn) {
    const wantHost = want
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .split("/")[0]
      .toLowerCase();
    const rowWebsite = String(row.website || row.websiteUrl || "")
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .split("/")[0]
      .toLowerCase();
    if (wantHost && rowWebsite && wantHost === rowWebsite) return true;
  }

  return false;
};

const pickCompanyRow = (items, requestedKey) => {
  const list = Array.isArray(items) ? items : [];
  const matched = list.find((r) => companyIdentitiesMatch(requestedKey, r));
  if (matched) return matched;
  // Single-result only when it independently matches the requested identity.
  // Never assume one dataset row belongs to every requested company.
  if (list.length === 1 && companyIdentitiesMatch(requestedKey, list[0])) {
    return list[0];
  }
  return null;
};

/** Cache schema version — bumps invalidate contaminated firmographics:v1 entries. */
const COMPANY_FIELDS_KEY = "firmographics:v2";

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
    identityKey: normCompanyKey(identityKey) || String(identityKey || "").trim(),
    fieldsKey: COMPANY_FIELDS_KEY,
  });

  const getCachedProfile = async (url) => {
    const cached = await getCachedDurable(profileKeyParts(url));
    if (cached) cacheHits += 1;
    return cached;
  };

  const rememberCompanyMiss = async (identityKey, meta = {}) => {
    const key = String(identityKey || "").trim();
    if (!key) return;
    await setCachedDurable(
      companyKeyParts(key),
      {
        __opsaiCompanyMiss: true,
        failedAt: new Date().toISOString(),
        status: meta.status || null,
        failureCode: meta.failureCode || null,
      },
      COMPANY_MISS_TTL_MS
    );
  };

  const getCachedCompany = async (identityKey) => {
    const cached = await getCachedDurable(companyKeyParts(identityKey));
    if (!cached) return null;
    // Recent FAILED/empty cooldown — treat as cache hit for spend control.
    if (isCompanyMissMarker(cached)) {
      cacheHits += 1;
      return cached;
    }
    // Revalidate before reuse — reject contaminated / mismatched cache rows.
    if (!companyIdentitiesMatch(identityKey, cached)) {
      return null;
    }
    cacheHits += 1;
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
      let collected;
      try {
        collected = await runEnrichmentActor({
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
          softFailOnActorError: true,
        });
      } catch (err) {
        // Credential / cancel / config errors still propagate; Actor runtime
        // failures are soft-failed by runEnrichmentActor when enabled.
        if (
          err?.code === "DATA_ENRICHMENT_APIFY_CANCELLED" ||
          err?.code === "DATA_ENRICHMENT_APIFY_CREDENTIAL_REQUIRED" ||
          err?.code === "DATA_ENRICHMENT_APIFY_INPUT_INVALID"
        ) {
          throw err;
        }
        for (const url of chunk) profileBatchAttempted.add(url);
        lastProfileRun = {
          actorRunId: null,
          datasetId: null,
          status: "EXCEPTION",
          itemCount: 0,
          requestedCount: chunk.length,
          matchedCount: 0,
          actorFailed: true,
          failureReason: err?.message || "profile_prefetch_failed",
          failureCode: err?.code || "DATA_ENRICHMENT_APIFY_RUN_FAILED",
          sampleKeys: [],
        };
        profileRunsMeta.push(lastProfileRun);
        continue;
      }
      const items = collected.items || [];
      let matched = 0;
      for (let i = 0; i < chunk.length; i += 1) {
        const url = chunk[i];
        // Always mark after the batch Actor covered this identity so getProfile
        // cannot start a duplicate paid run (budget-safe). Strict identity only —
        // never match solely by array index. Incomplete batch (N URLs → 1 item)
        // must not trigger N paid single-URL fallbacks.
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
        incompleteBatch:
          chunk.length > 1 && items.length > 0 && matched < chunk.length,
        actorFailed: collected.actorFailed === true,
        failureReason: collected.failureReason || null,
        failureCode: collected.failureCode || null,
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
      const cached = await getCachedCompany(key);
      if (cached) {
        /* cacheHits already counted inside getCachedCompany */
      } else need.push(key);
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
      let collected;
      try {
        collected = await runEnrichmentActor({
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
          softFailOnActorError: true,
        });
      } catch (err) {
        if (
          err?.code === "DATA_ENRICHMENT_APIFY_CANCELLED" ||
          err?.code === "DATA_ENRICHMENT_APIFY_CREDENTIAL_REQUIRED" ||
          err?.code === "DATA_ENRICHMENT_APIFY_INPUT_INVALID"
        ) {
          throw err;
        }
        for (const key of chunk) companyBatchAttempted.add(key);
        lastCompanyRun = {
          actorRunId: null,
          datasetId: null,
          status: "EXCEPTION",
          itemCount: 0,
          requestedCount: chunk.length,
          matchedCount: 0,
          emptyDataset: true,
          actorFailed: true,
          failureReason: err?.message || "company_prefetch_failed",
          failureCode: err?.code || "DATA_ENRICHMENT_APIFY_RUN_FAILED",
          failureHint:
            "Optional company enrichment failed. Incoming leads, native extraction, and profile enrichment are preserved. Do not purchase residential proxies automatically.",
          sampleKeys: [],
        };
        companyRunsMeta.push(lastCompanyRun);
        continue;
      }
      const items = collected.items || [];
      let matched = 0;
      const actorFailed = collected.actorFailed === true;
      for (let i = 0; i < chunk.length; i += 1) {
        const key = chunk[i];
        // Always mark — prevent duplicate company Actor charges on miss / FAILED.
        companyBatchAttempted.add(key);
        const row = pickCompanyRow(items, key);
        if (row) {
          matched += 1;
          await setCachedDurable(companyKeyParts(key), row, cacheTtlMs);
        } else if (actorFailed || items.length === 0) {
          await rememberCompanyMiss(key, {
            status: collected.status || "FAILED",
            failureCode: collected.failureCode || null,
          });
        }
      }
      lastCompanyRun = {
        actorRunId: collected.runId || null,
        datasetId: collected.datasetId || null,
        status: collected.status || null,
        itemCount: items.length,
        requestedCount: chunk.length,
        matchedCount: matched,
        emptyDataset: items.length === 0,
        actorFailed,
        failureReason: collected.failureReason || null,
        failureCode: collected.failureCode || null,
        failureHint: actorFailed
          ? `Company Actor ended with ${collected.status || "FAILED"}: ${
              collected.failureReason || "unknown"
            }. Preserve discovery leads; optional firmographics skipped. Residential-proxy suggestions from the Actor are unconfirmed and not auto-applied.`
          : items.length === 0
            ? "Company Actor returned an empty dataset. May be unavailable company pages, access restriction, rate limiting, or schema change — do not treat as successful enrichment."
            : matched === 0
              ? "Company Actor returned rows but none matched requested company identity."
              : null,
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
        softFailOnActorError: true,
      });
      if (collected.actorFailed) return null;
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
      if (cached) {
        if (isCompanyMissMarker(cached)) return null;
        return cached;
      }
      if (fixtureCompany) {
        if (!companyIdentitiesMatch(key, fixtureCompany)) return null;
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
        softFailOnActorError: true,
      });
      if (collected.actorFailed || !collected.items?.length) {
        companyBatchAttempted.add(key);
        await rememberCompanyMiss(key, {
          status: collected.status || "FAILED",
          failureCode: collected.failureCode || null,
        });
        return null;
      }
      const company = pickCompanyRow(collected.items, key);
      if (company) await setCachedDurable(companyKeyParts(key), company, cacheTtlMs);
      else {
        await rememberCompanyMiss(key, {
          status: collected.status || "SUCCEEDED",
          failureCode: "COMPANY_IDENTITY_UNMATCHED",
        });
      }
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
  isCompanyMissMarker,
  COMPANY_MISS_TTL_MS,
  chunkArray,
  pickProfileRow,
  pickProfileRowAtIndex,
  pickCompanyRow,
  companyIdentitiesMatch,
  companySlugFromUrl,
  normCompanyKey,
  normKey,
  publicIdFromUrl,
  COMPANY_FIELDS_KEY,
  DEFAULT_PROFILE_CHUNK,
  DEFAULT_COMPANY_CHUNK,
};
