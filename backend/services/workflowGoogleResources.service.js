/**
 * Credential-dependent Google resource lists (sites, GA4 properties, labels, sheet tabs).
 * Tokens stay in googleOAuth — this module never stores resources on credentials.
 */

const { googleApiRequest } = require("./googleOAuth.service");
const { parseSpreadsheetRef, classifyGscProperty } = require("./resourceLocator");

const listGscSitesForCredential = async ({ credentialId, workspaceId }) => {
  const result = await googleApiRequest({
    credentialId,
    workspaceId,
    requiredType: "google_gsc",
    url: "https://searchconsole.googleapis.com/webmasters/v3/sites",
    method: "GET",
  });
  const sites = (result.body?.siteEntry || []).map((s) => {
    const cls = classifyGscProperty(s.siteUrl);
    return {
      siteUrl: s.siteUrl,
      permissionLevel: s.permissionLevel,
      kind: cls.kind,
      label: cls.label,
    };
  });
  return { sites };
};

const listGa4PropertiesForCredential = async ({ credentialId, workspaceId }) => {
  const result = await googleApiRequest({
    credentialId,
    workspaceId,
    requiredType: "google_ga4",
    url: "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200",
    method: "GET",
  });
  const properties = [];
  for (const account of result.body?.accountSummaries || []) {
    for (const prop of account.propertySummaries || []) {
      const propertyId = String(prop.property || "").replace(/^properties\//, "");
      if (!propertyId) continue;
      properties.push({
        propertyId,
        displayName: prop.displayName || propertyId,
        account: account.displayName || account.account || "",
      });
    }
  }
  return { properties };
};

const listGmailLabelsForCredential = async ({ credentialId, workspaceId }) => {
  const result = await googleApiRequest({
    credentialId,
    workspaceId,
    requiredType: "google_gmail",
    url: "https://gmail.googleapis.com/gmail/v1/users/me/labels",
    method: "GET",
  });
  const labels = (result.body?.labels || []).map((l) => ({
    id: String(l.id || ""),
    name: String(l.name || l.id || ""),
    type: l.type || "",
  })).filter((l) => l.id);
  return { labels };
};

const listSheetTabsForSpreadsheet = async ({
  credentialId,
  workspaceId,
  spreadsheetId,
}) => {
  const parsed = parseSpreadsheetRef(spreadsheetId);
  const id = parsed.spreadsheetId;
  if (!id || id.includes("{{")) {
    const err = new Error("Spreadsheet ID is required to list tabs");
    err.code = "GOOGLE_BAD_REQUEST";
    throw err;
  }
  const result = await googleApiRequest({
    credentialId,
    workspaceId,
    requiredType: "google_sheets",
    url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?fields=sheets.properties`,
    method: "GET",
  });
  const sheets = (result.body?.sheets || []).map((s) => ({
    title: String(s.properties?.title || ""),
    sheetId: s.properties?.sheetId,
  })).filter((s) => s.title);
  return { spreadsheetId: id, sheets };
};

/** 0-based column index → A1 letters. */
const columnIndexToLetter = (index) => {
  let n = Number(index);
  if (!Number.isFinite(n) || n < 0) return "A";
  let out = "";
  n += 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || "A";
};

const letterToColumnIndex = (letters) => {
  const s = String(letters || "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
  if (!s) return 0;
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    n = n * 26 + (s.charCodeAt(i) - 64);
  }
  return Math.max(0, n - 1);
};

/**
 * M13.2.10 — Read ONLY the configured header row (no body rows / PII).
 * Bounded values.get: Sheet!{startCol}{row}:{endCol}{row}
 */
const fetchSheetHeaderRow = async ({
  credentialId,
  workspaceId,
  spreadsheetId,
  sheetName,
  headerRow = 1,
  range = "A:ZZ",
}) => {
  const parsed = parseSpreadsheetRef(spreadsheetId);
  const id = parsed.spreadsheetId;
  if (!id || id.includes("{{")) {
    const err = new Error("Spreadsheet ID is required to fetch headers");
    err.code = "GOOGLE_BAD_REQUEST";
    throw err;
  }
  const tab = String(sheetName || "").trim();
  if (!tab || tab.includes("{{")) {
    const err = new Error("Sheet tab is required to fetch headers");
    err.code = "GOOGLE_BAD_REQUEST";
    throw err;
  }

  const row = Math.max(1, Math.floor(Number(headerRow) || 1));
  const rangeRaw = String(range || "A:ZZ").trim();
  const cellPart = rangeRaw.includes("!")
    ? rangeRaw.slice(rangeRaw.lastIndexOf("!") + 1)
    : rangeRaw;
  const startMatch = cellPart.match(/^\$?([A-Za-z]+)/);
  const endMatch = cellPart.match(/:\$?([A-Za-z]+)/);
  const startColIdx = letterToColumnIndex(startMatch?.[1] || "A");
  // Cap end column so we never request an unbounded sheet body.
  const endColIdx = Math.min(
    letterToColumnIndex(endMatch?.[1] || "ZZ"),
    startColIdx + 200
  );
  const startLetter = columnIndexToLetter(startColIdx);
  const endLetter = columnIndexToLetter(Math.max(startColIdx, endColIdx));

  const quotedTab = tab.includes("'") || /[\s!]/.test(tab)
    ? `'${tab.replace(/'/g, "''")}'`
    : tab;
  const a1 = `${quotedTab}!${startLetter}${row}:${endLetter}${row}`;

  const result = await googleApiRequest({
    credentialId,
    workspaceId,
    requiredType: "google_sheets",
    url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      id
    )}/values/${encodeURIComponent(a1)}?majorDimension=ROWS`,
    method: "GET",
  });

  const rowValues = Array.isArray(result.body?.values?.[0])
    ? result.body.values[0]
    : [];
  const headers = rowValues.map((cell, index) => ({
    index: startColIdx + index,
    columnLetter: columnIndexToLetter(startColIdx + index),
    header: cell == null ? "" : String(cell),
  }));

  return {
    spreadsheetId: id,
    sheetName: tab,
    headerRow: row,
    range: a1,
    startColumn: startLetter,
    headers,
    headerCount: headers.filter((h) => String(h.header || "").trim()).length,
  };
};

module.exports = {
  listGscSitesForCredential,
  listGa4PropertiesForCredential,
  listGmailLabelsForCredential,
  listSheetTabsForSpreadsheet,
  fetchSheetHeaderRow,
  columnIndexToLetter,
  letterToColumnIndex,
};
