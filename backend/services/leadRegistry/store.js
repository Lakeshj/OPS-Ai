/**
 * Durable lead registry (MySQL) with in-memory fallback (M13.2.8).
 * Read/write leadId + serial_no. Never stores secrets.
 */

const { v4: uuidv4 } = require("uuid");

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

/** In-memory fallback keyed by workspace|workflow|leadId */
const memory = new Map();
const memorySerial = new Map();

const memKey = (workspaceId, leadId) => `${workspaceId}::${leadId}`;
const serialKey = (workspaceId, workflowId) =>
  `${workspaceId}::${workflowId || ""}`;

const getLeadRecord = async ({ workspaceId, leadId }) => {
  if (!workspaceId || !leadId) return null;
  const db = getPool();
  if (db) {
    try {
      const [rows] = await db.execute(
        `SELECT * FROM workflow_lead_records
         WHERE workspace_id = ? AND lead_id = ?
         LIMIT 1`,
        [String(workspaceId), String(leadId)]
      );
      if (rows.length) return mapRow(rows[0]);
    } catch {
      /* table may not exist yet */
    }
  }
  return memory.get(memKey(workspaceId, leadId)) || null;
};

/** Process-local serial locks to reduce duplicate serial races in memory mode. */
const serialLocks = new Map();

const withSerialLock = async (key, fn) => {
  const prev = serialLocks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  serialLocks.set(
    key,
    prev.then(() => gate)
  );
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (serialLocks.get(key) === gate) serialLocks.delete(key);
  }
};

const nextSerial = async ({ workspaceId, workflowId }) => {
  const wf = String(workflowId || "");
  const key = serialKey(workspaceId, wf);
  return withSerialLock(key, async () => {
    const db = getPool();
    if (db) {
      try {
        const [rows] = await db.execute(
          `SELECT COALESCE(MAX(serial_no), 0) + 1 AS next_serial
           FROM workflow_lead_records
           WHERE workspace_id = ? AND workflow_id = ?`,
          [String(workspaceId), wf]
        );
        const next = Number(rows[0]?.next_serial) || 1;
        memorySerial.set(key, next);
        return next;
      } catch {
        /* fall through */
      }
    }
    const next = (memorySerial.get(key) || 0) + 1;
    memorySerial.set(key, next);
    return next;
  });
};

const upsertLeadRecord = async (record) => {
  const workspaceId = String(record.workspaceId || "");
  const leadId = String(record.leadId || "");
  if (!workspaceId || !leadId) {
    throw new Error("workspaceId and leadId are required");
  }
  const workflowId = String(record.workflowId || "");
  const now = new Date();
  const existing = await getLeadRecord({ workspaceId, leadId });
  const serialNo =
    existing?.serialNo != null
      ? existing.serialNo
      : record.serialNo != null
        ? Number(record.serialNo)
        : await nextSerial({ workspaceId, workflowId });

  const sourcePostUrls = uniqueUrls([
    ...(existing?.sourcePostUrls || []),
    ...(record.sourcePostUrls || []),
    record.sourcePostUrl,
  ]);

  const merged = {
    id: existing?.id || uuidv4(),
    workspaceId,
    workflowId,
    leadId,
    serialNo,
    sourcePlatform: record.sourcePlatform || existing?.sourcePlatform || "linkedin",
    dedupePolicy: record.dedupePolicy || existing?.dedupePolicy || "post",
    postIdentityKey: record.postIdentityKey || existing?.postIdentityKey || null,
    companyIdentityKey:
      record.companyIdentityKey || existing?.companyIdentityKey || null,
    requirementFingerprint:
      record.requirementFingerprint || existing?.requirementFingerprint || null,
    sourcePostUrl: record.sourcePostUrl || existing?.sourcePostUrl || null,
    sourcePostUrls,
    status: record.status || existing?.status || "active",
    reviewFlag: record.reviewFlag != null ? record.reviewFlag : existing?.reviewFlag || null,
    payload: record.payload != null ? record.payload : existing?.payload || null,
    firstSeenAt: existing?.firstSeenAt || record.firstSeenAt || now,
    lastSeenAt: now,
    isNew: !existing,
  };

  memory.set(memKey(workspaceId, leadId), merged);

  const db = getPool();
  if (db) {
    try {
      await db.execute(
        `INSERT INTO workflow_lead_records
          (id, workspace_id, workflow_id, lead_id, serial_no, source_platform,
           dedupe_policy, post_identity_key, company_identity_key,
           requirement_fingerprint, source_post_url, source_post_urls_json,
           status, review_flag, payload_json, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           post_identity_key = COALESCE(VALUES(post_identity_key), post_identity_key),
           company_identity_key = COALESCE(VALUES(company_identity_key), company_identity_key),
           requirement_fingerprint = VALUES(requirement_fingerprint),
           source_post_url = COALESCE(VALUES(source_post_url), source_post_url),
           source_post_urls_json = VALUES(source_post_urls_json),
           status = VALUES(status),
           review_flag = VALUES(review_flag),
           payload_json = VALUES(payload_json),
           last_seen_at = VALUES(last_seen_at)`,
        [
          merged.id,
          workspaceId,
          workflowId,
          leadId,
          serialNo,
          merged.sourcePlatform,
          merged.dedupePolicy,
          merged.postIdentityKey,
          merged.companyIdentityKey,
          merged.requirementFingerprint,
          merged.sourcePostUrl,
          JSON.stringify(sourcePostUrls),
          merged.status,
          merged.reviewFlag,
          merged.payload != null ? JSON.stringify(merged.payload) : null,
          toMysqlDate(merged.firstSeenAt),
          toMysqlDate(merged.lastSeenAt),
        ]
      );
    } catch {
      /* memory still holds */
    }
  }

  return merged;
};

const findByCompanyIdentity = async ({
  workspaceId,
  workflowId,
  companyIdentityKey,
}) => {
  if (!workspaceId || !companyIdentityKey) return null;
  const db = getPool();
  if (db) {
    try {
      const [rows] = await db.execute(
        `SELECT * FROM workflow_lead_records
         WHERE workspace_id = ? AND workflow_id = ? AND company_identity_key = ?
           AND status = 'active'
         ORDER BY first_seen_at ASC
         LIMIT 1`,
        [String(workspaceId), String(workflowId || ""), String(companyIdentityKey)]
      );
      if (rows.length) return mapRow(rows[0]);
    } catch {
      /* ignore */
    }
  }
  for (const rec of memory.values()) {
    if (
      rec.workspaceId === workspaceId &&
      String(rec.workflowId || "") === String(workflowId || "") &&
      rec.companyIdentityKey === companyIdentityKey &&
      rec.status === "active"
    ) {
      return rec;
    }
  }
  return null;
};

const clearMemory = () => {
  memory.clear();
  memorySerial.clear();
};

const uniqueUrls = (values) => {
  const seen = new Set();
  const out = [];
  for (const raw of values || []) {
    const text = String(raw || "").trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
};

const toMysqlDate = (value) => {
  const d = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(d.getTime())) return new Date();
  return d;
};

const mapRow = (row) => {
  let urls = [];
  try {
    urls = row.source_post_urls_json
      ? JSON.parse(row.source_post_urls_json)
      : [];
  } catch {
    urls = [];
  }
  let payload = null;
  try {
    payload = row.payload_json ? JSON.parse(row.payload_json) : null;
  } catch {
    payload = null;
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workflowId: row.workflow_id,
    leadId: row.lead_id,
    serialNo: Number(row.serial_no),
    sourcePlatform: row.source_platform,
    dedupePolicy: row.dedupe_policy,
    postIdentityKey: row.post_identity_key,
    companyIdentityKey: row.company_identity_key,
    requirementFingerprint: row.requirement_fingerprint,
    sourcePostUrl: row.source_post_url,
    sourcePostUrls: Array.isArray(urls) ? urls : [],
    status: row.status,
    reviewFlag: row.review_flag,
    payload,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    isNew: false,
  };
};

module.exports = {
  getLeadRecord,
  upsertLeadRecord,
  findByCompanyIdentity,
  nextSerial,
  clearMemory,
};
