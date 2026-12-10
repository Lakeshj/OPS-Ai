/**
 * M13.2.14A — Cross-branch Apify budget coordination (estimated reservations).
 * Not a provider hard spend guarantee. No automatic paid fallback.
 */

const { v4: uuidv4 } = require("uuid");

let getPool = () => null;
try {
  const db = require("../../config/database");
  getPool = () => db.pool || null;
} catch {
  try {
    ({ getPool } = require("../../db/pool"));
  } catch {
    getPool = () => null;
  }
}

/** @type {Map<string, { reserved: number, consumed: number }>} */
const memory = new Map();

const memKey = (workspaceId, credentialId) =>
  `${workspaceId || ""}::${credentialId || ""}`;

const toMysqlDate = (d) => {
  if (!d) return null;
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString().slice(0, 19).replace("T", " ");
};

/**
 * Reserve estimated USD against workspace+credential shared pool.
 * Returns reservation id or null when DB unavailable (caller continues with
 * per-run maxTotalChargeUsd only).
 */
const reserveApifyBudget = async ({
  workspaceId,
  credentialId,
  workflowRunId = "",
  amountUsd,
  availableUsd = null,
  ttlMinutes = 30,
} = {}) => {
  const amount = Math.max(0, Number(amountUsd) || 0);
  const ws = String(workspaceId || "").trim();
  const cred = String(credentialId || "").trim();
  if (!amount || !ws || !cred) {
    return {
      ok: true,
      skipped: true,
      reason: "missing_context_or_zero",
      reservationId: null,
    };
  }

  const key = memKey(ws, cred);
  const db = typeof getPool === "function" ? getPool() : null;

  if (!db) {
    const cur = memory.get(key) || { reserved: 0, consumed: 0 };
    const open = cur.reserved - cur.consumed;
    if (
      availableUsd != null &&
      Number.isFinite(Number(availableUsd)) &&
      open + amount > Number(availableUsd) + 1e-9
    ) {
      return {
        ok: false,
        code: "APIFY_SHARED_BUDGET_EXCEEDED",
        reason: "Estimated shared free/paid allowance would be exceeded by concurrent branches.",
        reservationId: null,
        openReservedUsd: open,
      };
    }
    cur.reserved += amount;
    memory.set(key, cur);
    const id = `mem-${uuidv4()}`;
    memory.set(`res:${id}`, { amount, key, status: "reserved" });
    return {
      ok: true,
      reservationId: id,
      amountUsd: amount,
      ephemeral: true,
      limitation:
        "In-memory reservation only — not cross-process. Provider-side hard caps remain authoritative.",
    };
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [agg] = await conn.execute(
      `SELECT COALESCE(SUM(reserved_usd - consumed_usd), 0) AS open_usd
       FROM workflow_provider_budget_reservations
       WHERE workspace_id = ? AND credential_id = ? AND provider = 'apify'
         AND status IN ('reserved', 'partial')
         AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())`,
      [ws, cred]
    );
    const openUsd = Number(agg[0]?.open_usd) || 0;
    if (
      availableUsd != null &&
      Number.isFinite(Number(availableUsd)) &&
      openUsd + amount > Number(availableUsd) + 1e-9
    ) {
      await conn.rollback();
      return {
        ok: false,
        code: "APIFY_SHARED_BUDGET_EXCEEDED",
        reason:
          "Estimated shared Apify allowance would be exceeded by concurrent workflow branches.",
        openReservedUsd: openUsd,
        reservationId: null,
      };
    }
    const id = uuidv4();
    const expires = new Date(Date.now() + Math.max(5, ttlMinutes) * 60 * 1000);
    await conn.execute(
      `INSERT INTO workflow_provider_budget_reservations
        (id, workspace_id, credential_id, workflow_run_id, provider,
         reserved_usd, consumed_usd, status, expires_at)
       VALUES (?, ?, ?, ?, 'apify', ?, 0, 'reserved', ?)`,
      [id, ws, cred, String(workflowRunId || ""), amount, toMysqlDate(expires)]
    );
    await conn.commit();
    return {
      ok: true,
      reservationId: id,
      amountUsd: amount,
      ephemeral: false,
      limitation:
        "Reservation is estimated OpsAi coordination only; Apify account limits remain authoritative. Not a guaranteed hard spend cap.",
    };
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      /* ignore */
    }
    // Fall back to in-process memory gate (e.g. FK / table unavailable).
    const cur = memory.get(key) || { reserved: 0, consumed: 0 };
    const open = cur.reserved - cur.consumed;
    if (
      availableUsd != null &&
      Number.isFinite(Number(availableUsd)) &&
      open + amount > Number(availableUsd) + 1e-9
    ) {
      return {
        ok: false,
        code: "APIFY_SHARED_BUDGET_EXCEEDED",
        reason:
          "Estimated shared free/paid allowance would be exceeded by concurrent branches.",
        reservationId: null,
        openReservedUsd: open,
        limitation:
          "DB reservation unavailable; in-memory fallback enforced the estimated gate.",
      };
    }
    cur.reserved += amount;
    memory.set(key, cur);
    const id = `mem-${uuidv4()}`;
    memory.set(`res:${id}`, { amount, key, status: "reserved" });
    return {
      ok: true,
      reservationId: id,
      amountUsd: amount,
      ephemeral: true,
      reason: err?.message || "budget_table_unavailable",
      limitation:
        "Shared budget table unavailable — using in-process estimated reservation. Not cross-process.",
    };
  } finally {
    conn.release();
  }
};

const reconcileApifyBudget = async ({
  reservationId,
  consumedUsd = 0,
  release = false,
} = {}) => {
  const id = String(reservationId || "").trim();
  if (!id) return { ok: true, skipped: true };
  const consumed = Math.max(0, Number(consumedUsd) || 0);

  if (id.startsWith("mem-")) {
    const res = memory.get(`res:${id}`);
    if (res) {
      const cur = memory.get(res.key) || { reserved: 0, consumed: 0 };
      cur.consumed += Math.min(res.amount, consumed);
      if (release) cur.reserved = Math.max(0, cur.reserved - res.amount);
      memory.set(res.key, cur);
      memory.delete(`res:${id}`);
    }
    return { ok: true, ephemeral: true };
  }

  const db = typeof getPool === "function" ? getPool() : null;
  if (!db) return { ok: true, skipped: true };

  try {
    await db.execute(
      `UPDATE workflow_provider_budget_reservations
       SET consumed_usd = LEAST(reserved_usd, ?),
           status = CASE
             WHEN ? = 1 THEN 'released'
             WHEN ? >= reserved_usd THEN 'consumed'
             ELSE 'partial'
           END
       WHERE id = ?`,
      [consumed, release ? 1 : 0, consumed, id]
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err?.message || "reconcile_failed" };
  }
};

/** Release stale reservations (failed / cancelled runs). */
const releaseExpiredApifyBudgets = async () => {
  const db = typeof getPool === "function" ? getPool() : null;
  if (!db) return { released: 0 };
  try {
    const [result] = await db.execute(
      `UPDATE workflow_provider_budget_reservations
       SET status = 'expired', consumed_usd = reserved_usd
       WHERE status IN ('reserved', 'partial')
         AND expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP()`
    );
    return { released: result?.affectedRows || 0 };
  } catch {
    return { released: 0 };
  }
};

const _resetMemoryForTests = () => memory.clear();

module.exports = {
  reserveApifyBudget,
  reconcileApifyBudget,
  releaseExpiredApifyBudgets,
  _resetMemoryForTests,
};
