/**
 * M13.2.14A.1 — Short-lived compatible discovery search reuse + in-flight coalescing.
 * In-process only — not cross-host. Never reuses incompatible configs.
 * Transient failures are not cached.
 */

const crypto = require("node:crypto");

const DEFAULT_TTL_MS = 10 * 60 * 1000;

/** @type {Map<string, { at: number, runId: string, items: any[], status: string, datasetId?: string|null }>} */
const cache = new Map();

/** @type {Map<string, Promise<any>>} */
const inflight = new Map();

const buildSearchReuseKey = ({
  credentialId,
  actorId,
  search,
  postedLimit,
  sortBy,
  maxItems,
  workspaceId = "",
} = {}) => {
  const payload = {
    workspaceId: String(workspaceId || ""),
    credentialId: String(credentialId || ""),
    actorId: String(actorId || ""),
    search: String(search || "").trim().toLowerCase(),
    postedLimit: String(postedLimit || ""),
    sortBy: String(sortBy || ""),
    maxItemsBucket: Math.ceil(Math.max(1, Number(maxItems) || 1) / 10) * 10,
  };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex")
    .slice(0, 40);
};

const getReusableSearch = (key, { ttlMs = DEFAULT_TTL_MS } = {}) => {
  if (!key) return null;
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttlMs) {
    cache.delete(key);
    return null;
  }
  return hit;
};

const putReusableSearch = (key, value) => {
  if (!key || !value?.runId) return;
  // Never permanently cache failures / empty aborted runs as success.
  const status = String(value.status || "").toUpperCase();
  if (status && status !== "SUCCEEDED" && status !== "TIMED-OUT" && status !== "TIMED_OUT") {
    return;
  }
  cache.set(key, {
    at: Date.now(),
    runId: value.runId,
    items: Array.isArray(value.items) ? value.items : [],
    status: value.status || "SUCCEEDED",
    datasetId: value.datasetId || null,
  });
  if (cache.size > 200) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
};

/**
 * Coalesce concurrent equivalent Actor starts onto one Promise.
 * starter() must perform the real start+collect and resolve to collect result.
 */
const coalesceSearchExecution = async (key, starter) => {
  if (!key || typeof starter !== "function") {
    return { coalesced: false, result: await starter() };
  }
  if (inflight.has(key)) {
    const result = await inflight.get(key);
    return { coalesced: true, result };
  }
  const work = (async () => starter())().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, work);
  const result = await work;
  return { coalesced: false, result };
};

const _resetForTests = () => {
  cache.clear();
  inflight.clear();
};

module.exports = {
  buildSearchReuseKey,
  getReusableSearch,
  putReusableSearch,
  coalesceSearchExecution,
  DEFAULT_TTL_MS,
  _resetForTests,
};
