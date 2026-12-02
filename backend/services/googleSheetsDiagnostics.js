/**
 * Sanitized Google Sheets write diagnostics (M13.2.3).
 * Never log OAuth tokens, credentials, contact details, or full sheet contents.
 */

const SAFE = new Set([
  "runId",
  "nodeId",
  "workspaceId",
  "operation",
  "spreadsheetId",
  "sheet",
  "matchColumn",
  "inputCount",
  "mappedCount",
  "matched",
  "appended",
  "updated",
  "unchanged",
  "skipped",
  "failed",
  "cellsUpdated",
  "headersCount",
  "durationMs",
  "code",
  "reason",
  "skippedEmpty",
  "overwriteEmptyOnUpdate",
  "existingMatchKeys",
  "duplicateMatchKeysInSheet",
  "skipReasons",
  "headersWritten",
  "columnsAdded",
  "updatedRange",
  "destRange",
  "headerAction",
  "dataRowsPreserved",
  "matchColumnConfigured",
  "rangePart",
  "tableStartCol",
  "lastOccupiedRowIndex",
  "rowsToAppend",
  "headersCount",
  "writeMode",
  "nextRow",
  "sheetId",
  "rowCount",
  "columnCount",
  "requiredRows",
  "requiredCols",
  "addedRows",
  "addedCols",
  "expanded",
  "httpStatus",
  "googleReason",
  "googleMessage",
  "providerStatus",
  "expectedRange",
  "absoluteCol",
  "startRow",
  "endRow",
]);

const strip = (value, depth = 0) => {
  if (value == null || depth > 4) return value;
  if (typeof value !== "object") {
    if (typeof value === "string" && value.length > 80) {
      return `${value.slice(0, 24)}…`;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 30).map((v) => strip(v, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (/token|secret|authorization|cookie|email|phone|access/i.test(k)) {
      out[k] = "[redacted]";
      continue;
    }
    if (SAFE.has(k) || depth === 0) out[k] = strip(v, depth + 1);
  }
  return out;
};

const logSheets = (event, payload = {}) => {
  const name = String(event || "").startsWith("sheets_")
    ? String(event)
    : `sheets_${event}`;
  try {
    console.log(
      JSON.stringify({
        event: name,
        at: new Date().toISOString(),
        ...strip(payload),
      })
    );
  } catch {
    console.log(JSON.stringify({ event: name, at: new Date().toISOString() }));
  }
};

module.exports = { logSheets, strip };
