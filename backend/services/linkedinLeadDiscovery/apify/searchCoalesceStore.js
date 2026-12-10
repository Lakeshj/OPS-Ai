/**
 * M13.2.14A.1 — Cross-process search coalescing via DB when available.
 * Falls back to in-process-only when pool is unavailable (tests / single worker).
 * Stores run ids only — never tokens or full result payloads permanently on failure.
 */

const { v4: uuidv4 } = require("uuid");

let getPool = () => null;
try {
  // Prefer shared MySQL pool used by workflow_runs / jobs.
  const db = require("../../../config/database");
  getPool = () => db.pool || null;
} catch {
  try {
    ({ getPool } = require("../../../db/pool"));
  } catch {
    getPool = () => null;
  }
}

const toMysqlDate = (d) => {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString().slice(0, 19).replace("T", " ");
};

const claimSearchInflight = async ({
  searchKey,
  workspaceId = "",
  credentialFingerprint = "",
  ttlMs = 15 * 60 * 1000,
} = {}) => {
  const key = String(searchKey || "").trim();
  if (!key) return { claimed: true, mode: "noop" };

  const db = typeof getPool === "function" ? getPool() : null;
  if (!db) {
    return {
      claimed: true,
      mode: "memory_only",
      limitation:
        "No DB pool — cross-process search coalescing unavailable in this process.",
    };
  }

  const expires = new Date(Date.now() + Math.max(60_000, ttlMs));
  try {
    await db.execute(
      `INSERT INTO workflow_provider_search_inflight
        (search_key, workspace_id, credential_fingerprint, provider, status, expires_at)
       VALUES (?, ?, ?, 'apify', 'inflight', ?)`,
      [
        key,
        String(workspaceId || "").slice(0, 64),
        String(credentialFingerprint || "").slice(0, 64),
        toMysqlDate(expires),
      ]
    );
    return { claimed: true, mode: "db" };
  } catch (err) {
    if (err?.code === "ER_NO_SUCH_TABLE") {
      return {
        claimed: true,
        mode: "memory_only",
        limitation:
          "workflow_provider_search_inflight missing — run db:migrate for cross-process coalesce.",
      };
    }
    if (err?.code !== "ER_DUP_ENTRY") throw err;
    const [rows] = await db.execute(
      `SELECT search_key, status, apify_run_id, dataset_id, error_code, expires_at
       FROM workflow_provider_search_inflight
       WHERE search_key = ?
       LIMIT 1`,
      [key]
    );
    const row = rows[0];
    if (!row) return { claimed: true, mode: "db_retry" };
    if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
      await db.execute(
        `DELETE FROM workflow_provider_search_inflight WHERE search_key = ?`,
        [key]
      );
      return claimSearchInflight({
        searchKey: key,
        workspaceId,
        credentialFingerprint,
        ttlMs,
      });
    }
    return {
      claimed: false,
      mode: "db",
      existing: {
        status: row.status,
        apifyRunId: row.apify_run_id || null,
        datasetId: row.dataset_id || null,
        errorCode: row.error_code || null,
      },
    };
  }
};

const attachApifyRunId = async (searchKey, apifyRunId, datasetId = null) => {
  const key = String(searchKey || "").trim();
  const db = typeof getPool === "function" ? getPool() : null;
  if (!key || !db || !apifyRunId) return;
  await db.execute(
    `UPDATE workflow_provider_search_inflight
     SET apify_run_id = ?, dataset_id = COALESCE(?, dataset_id), status = 'running',
         updated_at = CURRENT_TIMESTAMP
     WHERE search_key = ?`,
    [String(apifyRunId), datasetId || null, key]
  );
};

const completeSearchInflight = async (
  searchKey,
  { status = "succeeded", apifyRunId = null, datasetId = null, errorCode = null } = {}
) => {
  const key = String(searchKey || "").trim();
  const db = typeof getPool === "function" ? getPool() : null;
  if (!key || !db) return;

  const normalized = String(status || "").toLowerCase();
  if (normalized === "failed" || normalized === "aborted" || normalized === "cancelled") {
    // Do not permanently cache transient failures.
    await db.execute(
      `DELETE FROM workflow_provider_search_inflight WHERE search_key = ?`,
      [key]
    );
    return;
  }

  await db.execute(
    `UPDATE workflow_provider_search_inflight
     SET status = ?, apify_run_id = COALESCE(?, apify_run_id),
         dataset_id = COALESCE(?, dataset_id), error_code = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE search_key = ?`,
    [
      normalized === "succeeded" ? "succeeded" : normalized,
      apifyRunId,
      datasetId,
      errorCode,
      key,
    ]
  );
};

const waitForAttachedRunId = async (
  searchKey,
  { timeoutMs = 120_000, pollMs = 500 } = {}
) => {
  const key = String(searchKey || "").trim();
  const db = typeof getPool === "function" ? getPool() : null;
  if (!key || !db) return null;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const [rows] = await db.execute(
      `SELECT status, apify_run_id, dataset_id, error_code
       FROM workflow_provider_search_inflight WHERE search_key = ? LIMIT 1`,
      [key]
    );
    const row = rows[0];
    if (!row) return null;
    if (row.apify_run_id) {
      return {
        status: row.status,
        apifyRunId: row.apify_run_id,
        datasetId: row.dataset_id || null,
        errorCode: row.error_code || null,
      };
    }
    if (row.status === "failed" || row.error_code) {
      return {
        status: row.status,
        apifyRunId: null,
        datasetId: null,
        errorCode: row.error_code || "SEARCH_COALESCE_FAILED",
      };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return null;
};

/** Test helper — no-op when DB missing. */
const _resetForTests = async () => {
  const db = typeof getPool === "function" ? getPool() : null;
  if (!db) return;
  try {
    await db.execute(`DELETE FROM workflow_provider_search_inflight`);
  } catch {
    /* table may not exist in unit tests */
  }
};

module.exports = {
  claimSearchInflight,
  attachApifyRunId,
  completeSearchInflight,
  waitForAttachedRunId,
  _resetForTests,
  _testId: () => uuidv4(),
};
