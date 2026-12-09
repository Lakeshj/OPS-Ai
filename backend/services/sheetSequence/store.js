/**
 * M13.2.14A — Independent per-tab spreadsheet display serials.
 * Does not replace lead registry serialNo / leadId.
 */

const { v4: uuidv4 } = require("uuid");

let getPool = () => null;
try {
  ({ getPool } = require("../../db/pool"));
} catch {
  getPool = () => null;
}

/** @type {Map<string, number>} */
const memoryNext = new Map();

const destKey = (workspaceId, spreadsheetId, sheetKey) =>
  `${workspaceId}::${spreadsheetId}::${sheetKey}`;

const normalizeSheetKey = (sheet) =>
  String(sheet || "")
    .trim()
    .toLowerCase() || "__default__";

/**
 * Allocate `count` consecutive display serials for a destination tab.
 * Returns the first value; callers assign first..first+count-1.
 */
const allocateSheetDisplaySerials = async ({
  workspaceId,
  spreadsheetId,
  sheet,
  count = 1,
} = {}) => {
  const ws = String(workspaceId || "").trim();
  const ss = String(spreadsheetId || "").trim();
  const sheetKey = normalizeSheetKey(sheet);
  const n = Math.max(1, Math.min(Math.round(Number(count) || 1), 500));
  if (!ws || !ss) {
    // Offline / missing context: ephemeral sequence per process.
    const key = destKey(ws || "_", ss || "_", sheetKey);
    const start = memoryNext.get(key) || 1;
    memoryNext.set(key, start + n);
    return { first: start, count: n, sheetKey, ephemeral: true };
  }

  const key = destKey(ws, ss, sheetKey);
  const db = typeof getPool === "function" ? getPool() : null;
  if (!db) {
    const start = memoryNext.get(key) || 1;
    memoryNext.set(key, start + n);
    return { first: start, count: n, sheetKey, ephemeral: true };
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute(
      `SELECT id, next_value FROM workflow_sheet_sequences
       WHERE workspace_id = ? AND spreadsheet_id = ? AND sheet_key = ?
       FOR UPDATE`,
      [ws, ss, sheetKey]
    );
    let first;
    if (!rows.length) {
      first = 1;
      await conn.execute(
        `INSERT INTO workflow_sheet_sequences
          (id, workspace_id, spreadsheet_id, sheet_key, next_value)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), ws, ss, sheetKey, first + n]
      );
    } else {
      first = Number(rows[0].next_value) || 1;
      await conn.execute(
        `UPDATE workflow_sheet_sequences SET next_value = ? WHERE id = ?`,
        [first + n, rows[0].id]
      );
    }
    await conn.commit();
    memoryNext.set(key, first + n);
    return { first, count: n, sheetKey, ephemeral: false };
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      /* ignore */
    }
    // Fallback to memory so sheet writes are not blocked by migration lag.
    const start = memoryNext.get(key) || 1;
    memoryNext.set(key, start + n);
    return {
      first: start,
      count: n,
      sheetKey,
      ephemeral: true,
      fallbackReason: err?.message || "sheet_sequence_db_unavailable",
    };
  } finally {
    conn.release();
  }
};

/** Test helper — reset in-memory counters. */
const _resetMemoryForTests = () => {
  memoryNext.clear();
};

module.exports = {
  allocateSheetDisplaySerials,
  normalizeSheetKey,
  _resetMemoryForTests,
};
