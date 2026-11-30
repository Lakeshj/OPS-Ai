/**
 * Durable enrichment cache (MySQL) with in-memory fallback (M13.2).
 * Never stores API keys. Payload is provider response JSON only.
 */

const { v4: uuidv4 } = require("uuid");
const {
  cacheKey,
  getCached: getMemory,
  setCached: setMemory,
  clearCache: clearMemory,
  DEFAULT_TTL_MS,
} = require("./cache");

let pool = null;
const getPool = () => {
  if (pool) return pool;
  try {
    const db = require("../../config/database");
    pool = db.pool || db;
  } catch {
    pool = null;
  }
  return pool;
};

const getCachedDurable = async (keyParts) => {
  const key = cacheKey(keyParts);
  const mem = getMemory(key);
  if (mem) return mem;

  const db = getPool();
  const workspaceId = keyParts.workspaceId;
  if (!db || !workspaceId) return null;
  try {
    const [rows] = await db.execute(
      `SELECT payload_json, expires_at
       FROM workflow_enrichment_cache
       WHERE workspace_id = ? AND provider = ? AND kind = ?
         AND identity_key = ? AND fields_key = ?
       LIMIT 1`,
      [
        String(workspaceId),
        String(keyParts.provider || ""),
        String(keyParts.kind || ""),
        String(keyParts.identityKey || "").slice(0, 255),
        String(keyParts.fieldsKey || "").slice(0, 191),
      ]
    );
    if (!rows.length) return null;
    if (new Date(rows[0].expires_at).getTime() <= Date.now()) {
      await db.execute(
        `DELETE FROM workflow_enrichment_cache WHERE workspace_id = ? AND provider = ? AND kind = ? AND identity_key = ? AND fields_key = ?`,
        [
          String(workspaceId),
          String(keyParts.provider || ""),
          String(keyParts.kind || ""),
          String(keyParts.identityKey || "").slice(0, 255),
          String(keyParts.fieldsKey || "").slice(0, 191),
        ]
      );
      return null;
    }
    const payload = JSON.parse(rows[0].payload_json);
    setMemory(key, payload, Math.max(60_000, new Date(rows[0].expires_at) - Date.now()));
    return payload;
  } catch {
    return null;
  }
};

const setCachedDurable = async (keyParts, value, ttlMs = DEFAULT_TTL_MS) => {
  const key = cacheKey(keyParts);
  const ttl = Math.max(Number(ttlMs) || DEFAULT_TTL_MS, 60_000);
  setMemory(key, value, ttl);

  const db = getPool();
  const workspaceId = keyParts.workspaceId;
  if (!db || !workspaceId || value == null) return;
  const expiresAt = new Date(Date.now() + ttl);
  const payload = JSON.stringify(value);
  try {
    await db.execute(
      `INSERT INTO workflow_enrichment_cache
        (id, workspace_id, provider, kind, identity_key, fields_key, payload_json, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         payload_json = VALUES(payload_json),
         expires_at = VALUES(expires_at),
         updated_at = CURRENT_TIMESTAMP`,
      [
        uuidv4(),
        String(workspaceId),
        String(keyParts.provider || ""),
        String(keyParts.kind || ""),
        String(keyParts.identityKey || "").slice(0, 255),
        String(keyParts.fieldsKey || "").slice(0, 191),
        payload,
        expiresAt,
      ]
    );
  } catch {
    // Table may not exist yet in older envs — memory cache still works.
  }
};

const clearDurableCache = async (workspaceId) => {
  clearMemory(workspaceId);
  const db = getPool();
  if (!db || !workspaceId) return;
  try {
    await db.execute(
      `DELETE FROM workflow_enrichment_cache WHERE workspace_id = ?`,
      [String(workspaceId)]
    );
  } catch {
    /* ignore */
  }
};

module.exports = {
  getCachedDurable,
  setCachedDurable,
  clearDurableCache,
  cacheKey,
  DEFAULT_TTL_MS,
};
