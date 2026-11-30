/**
 * Workspace-scoped enrichment cache (in-process). Prevents duplicate lookups.
 * Not a durable store — safe default for offline / single-process backend.
 */

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** @type {Map<string, { expiresAt: number, value: any }>} */
const STORE = new Map();

const cacheKey = ({
  workspaceId,
  provider,
  kind,
  identityKey,
  fieldsKey,
}) =>
  [
    String(workspaceId || "anon"),
    String(provider || ""),
    String(kind || ""),
    String(identityKey || ""),
    String(fieldsKey || ""),
  ].join("|");

const getCached = (key) => {
  const row = STORE.get(key);
  if (!row) return null;
  if (Date.now() > row.expiresAt) {
    STORE.delete(key);
    return null;
  }
  return row.value;
};

const setCached = (key, value, ttlMs = DEFAULT_TTL_MS) => {
  STORE.set(key, {
    expiresAt: Date.now() + Math.max(Number(ttlMs) || DEFAULT_TTL_MS, 60_000),
    value,
  });
};

const clearCache = (workspaceId) => {
  if (!workspaceId) {
    STORE.clear();
    return;
  }
  const prefix = `${workspaceId}|`;
  for (const key of STORE.keys()) {
    if (key.startsWith(prefix)) STORE.delete(key);
  }
};

module.exports = {
  cacheKey,
  getCached,
  setCached,
  clearCache,
  DEFAULT_TTL_MS,
};
