/**
 * Part 14D.5 — Native Google execution nodes (GSC, GA4, Gmail, Sheets).
 * Uses googleOAuth.service — never stores tokens on the node.
 */

const {
  googleApiRequest,
  sanitizeGoogleError,
} = require("./googleOAuth.service");
const { resolvePrimaryAndComparison } = require("./workflowGoogleDateRange");
const { parseSpreadsheetRef } = require("./resourceLocator");
const {
  GA4_METRICS,
  GA4_DIMENSIONS,
} = require("./ga4Catalog");
const { sortGscPerformanceRows } = require("./gscPerformanceSort");
const { logSheets } = require("./googleSheetsDiagnostics");
const {
  normalizeValueFormat,
  normalizeDatePattern,
  formatMappedValue,
  patternToSheetsNumberFormat,
} = require("./sheetsValueFormat");
const {
  allocateSheetDisplaySerials,
} = require("./sheetSequence/store");

const GSC_ROW_MAX = 5000;
const GSC_RETURN_ALL_MAX = 10000;
const GA4_ROW_MAX = 10000;
const GMAIL_LIST_MAX = 100;
const GMAIL_ATTACH_MAX_BYTES = 10 * 1024 * 1024;
const SHEETS_ROW_MAX = 10000;

const interpolateFn = (template, ctx) => {
  const { interpolate } = require("./workflowNodes.service");
  return interpolate(template, ctx);
};

const mappingsUseSheetDisplaySerial = (mappings) =>
  (Array.isArray(mappings) ? mappings : []).some((m) => {
    const path = String(m?.path || "").trim();
    return path === "sheetDisplaySerial" || path === "sheet_display_serial";
  });

const stampSheetDisplaySerial = (item, value) => {
  if (item && typeof item === "object" && !Array.isArray(item) && "json" in item) {
    return {
      ...item,
      json: {
        ...(item.json && typeof item.json === "object" ? item.json : {}),
        sheetDisplaySerial: value,
      },
    };
  }
  if (item && typeof item === "object") {
    return { ...item, sheetDisplaySerial: value };
  }
  return { sheetDisplaySerial: value };
};

/**
 * Assign tab-local display serials for appends; preserve existing Sr. No. on update.
 * Only activates when a column mapping path is sheetDisplaySerial.
 */
const prepareItemsWithSheetDisplaySerials = async ({
  writeItems,
  mappings,
  workspaceId,
  spreadsheetId,
  sheet,
  existingValues = [],
  headers = [],
  hasHeaderRow = true,
  existingIndexByKey = null,
  resolveMatchKey = null,
} = {}) => {
  if (!mappingsUseSheetDisplaySerial(mappings) || !writeItems?.length) {
    return { items: writeItems, allocated: 0, preserved: 0 };
  }
  const srHeaderIndex = (headers || []).findIndex((h) => {
    const key = normalizeHeaderKey(h).replace(/[^a-z0-9]/g, "");
    return key === "srno" || key === "serialno" || key === "sno";
  });
  const dataStart = hasHeaderRow ? 1 : 0;
  let appendCount = 0;
  const plan = writeItems.map((it) => {
    const matchKey =
      typeof resolveMatchKey === "function" ? resolveMatchKey(it) : null;
    const sheetRowIndex =
      matchKey && existingIndexByKey?.has(matchKey)
        ? existingIndexByKey.get(matchKey)
        : null;
    if (sheetRowIndex != null && sheetRowIndex >= dataStart) {
      const existingRow = existingValues[sheetRowIndex] || [];
      let existingSerial = null;
      if (srHeaderIndex >= 0) {
        const raw = existingRow[srHeaderIndex];
        const n = Number(String(raw == null ? "" : raw).replace(/^'/, "").trim());
        if (Number.isFinite(n) && n > 0) existingSerial = n;
      }
      return { it, mode: "preserve", serial: existingSerial };
    }
    appendCount += 1;
    return { it, mode: "allocate", serial: null };
  });

  let nextSerial = null;
  let allocated = 0;
  let preserved = 0;
  if (appendCount > 0) {
    const alloc = await allocateSheetDisplaySerials({
      workspaceId,
      spreadsheetId,
      sheet,
      count: appendCount,
    });
    nextSerial = alloc.first;
  }

  const items = plan.map((entry) => {
    if (entry.mode === "preserve" && entry.serial != null) {
      preserved += 1;
      return stampSheetDisplaySerial(entry.it, entry.serial);
    }
    if (entry.mode === "preserve" && entry.serial == null) {
      // Matched row without readable Sr. No. — leave absent so update keeps cell.
      return entry.it;
    }
    const serial = nextSerial;
    nextSerial += 1;
    allocated += 1;
    return stampSheetDisplaySerial(entry.it, serial);
  });

  return { items, allocated, preserved };
};

const itemPayload = (item) => {
  if (item && typeof item === "object" && !Array.isArray(item) && "json" in item) {
    return item.json;
  }
  return item;
};

const inputItemsOf = (context) => {
  // Preserve an explicit empty array (e.g. enrichment returned 0 items) —
  // do not invent a blank [{json:{}}] that can mask skippedEmpty writes.
  if (Array.isArray(context.inputItems)) {
    return context.inputItems;
  }
  if (context.input != null) return [{ json: context.input }];
  return [{ json: {} }];
};

const expr = (value, context, item) => {
  if (value == null) return "";
  if (typeof value !== "string") return value;
  if (!value.includes("{{")) return value;
  return interpolateFn(value, {
    input: itemPayload(item) ?? context.input,
    steps: context.steps,
    item,
    items: context.items,
  });
};

/** Turn an AI opportunities payload into the same report Result shows. */
const emailBody = (value) => {
  const { humanizeWorkflowText } = require("./workflowNodes.service");
  return humanizeWorkflowText(value);
};

const requireCredential = (data, connectProduct) => {
  const id = String(data.credentialId || "").trim();
  if (!id) {
    const err = new Error(
      connectProduct
        ? `Connect ${connectProduct} to continue.`
        : "Select a Google credential"
    );
    err.code = "GOOGLE_CREDENTIAL_REQUIRED";
    throw err;
  }
  return id;
};

const encodeSiteUrl = (siteUrl) => encodeURIComponent(String(siteUrl || "").trim());

const tagPeriodRow = (json, period, range) => {
  if (!period) return json;
  return {
    ...json,
    period,
    rangeStartDate: range.startDate,
    rangeEndDate: range.endDate,
  };
};

const gscQuery = async (node, context, item) => {
  const data = node.data || {};
  const credentialId = requireCredential(data, "Google Search Console");
  const siteUrl = String(expr(data.siteUrl, context, item) || "").trim();
  if (!siteUrl) {
    throw new Error("Search Console site URL is required");
  }
  const dimension = String(
    data.dimension || (data.operation === "getPages" ? "page" : "query")
  );
  const dim = dimension === "page" ? "page" : "query";
  const ranges = resolvePrimaryAndComparison(data, {
    startDate: expr(data.startDate, context, item),
    endDate: expr(data.endDate, context, item),
    comparisonStartDate: expr(data.comparisonStartDate, context, item),
    comparisonEndDate: expr(data.comparisonEndDate, context, item),
  });
  const primary = ranges.dateRange;
  const comparison = ranges.comparison;
  const rowLimit = Math.min(
    Math.max(Number(data.rowLimit) || 1000, 1),
    data.returnAll ? GSC_RETURN_ALL_MAX : GSC_ROW_MAX
  );
  const searchType = data.searchType ? String(data.searchType) : undefined;
  const dataState = data.dataState ? String(data.dataState) : undefined;
  const aggregationType = data.aggregationType ? String(data.aggregationType) : undefined;

  const fetchPeriodRows = async (range, period) => {
    const rows = [];
    let startRow = Math.max(Number(data.startRow) || 0, 0);
    const pageSize = Math.min(rowLimit, 25000);

    while (rows.length < rowLimit) {
      const remaining = rowLimit - rows.length;
      const body = {
        startDate: range.startDate,
        endDate: range.endDate,
        dimensions: [dim],
        rowLimit: Math.min(remaining, pageSize),
        startRow,
      };
      if (searchType) body.searchType = searchType;
      if (dataState) body.dataState = dataState;
      if (aggregationType) body.aggregationType = aggregationType;

      const res = await googleApiRequest({
        credentialId,
        workspaceId: context.workspaceId,
        requiredType: "google_gsc",
        url: `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeSiteUrl(siteUrl)}/searchAnalytics/query`,
        method: "POST",
        body,
        timeoutMs: Number(data.timeoutMs) || 25000,
      });
      const batch = Array.isArray(res.body?.rows) ? res.body.rows : [];
      for (const row of batch) {
        const keys = Array.isArray(row.keys) ? row.keys : [];
        const value = keys[0] || "";
        // Canonical table columns: query|page, clicks, impressions, ctr, position.
        // Do not also emit `key` — it duplicates query/page.
        const json = {
          clicks: Number(row.clicks) || 0,
          impressions: Number(row.impressions) || 0,
          ctr: Number(row.ctr) || 0,
          position: Number(row.position) || 0,
        };
        if (dim === "page") json.page = value;
        else json.query = value;
        rows.push({
          json: tagPeriodRow(json, period, range),
        });
      }
      if (batch.length === 0 || !data.returnAll) break;
      startRow += batch.length;
      if (batch.length < body.rowLimit) break;
    }
    return sortGscPerformanceRows(rows, { dimensionKey: dim, limit: rowLimit });
  };

  let rows;
  let primaryRowCount;
  let comparisonRowCount = 0;
  if (comparison.enabled) {
    const primaryRows = await fetchPeriodRows(primary, "primary");
    const comparisonRows = await fetchPeriodRows(
      { startDate: comparison.startDate, endDate: comparison.endDate },
      "comparison"
    );
    primaryRowCount = primaryRows.length;
    comparisonRowCount = comparisonRows.length;
    // Keep periods distinguishable — concatenate tagged sets, never merge metrics.
    rows = [...primaryRows, ...comparisonRows];
  } else {
    rows = await fetchPeriodRows(primary, null);
    primaryRowCount = rows.length;
  }

  return {
    items: rows,
    output: {
      siteUrl,
      dimension: dim,
      startDate: primary.startDate,
      endDate: primary.endDate,
      rowCount: rows.length,
      dateRange: {
        startDate: primary.startDate,
        endDate: primary.endDate,
        preset: primary.preset,
      },
      ...(comparison.enabled
        ? {
            comparison: {
              enabled: true,
              startDate: comparison.startDate,
              endDate: comparison.endDate,
              primaryRowCount,
              comparisonRowCount,
            },
          }
        : {}),
    },
    resolved: {
      credentialId,
      siteUrl,
      dimension: dim,
      rowLimit,
      startDate: primary.startDate,
      endDate: primary.endDate,
      dateRange: {
        startDate: primary.startDate,
        endDate: primary.endDate,
        preset: primary.preset,
      },
      ...(comparison.enabled
        ? {
            comparison: {
              enabled: true,
              startDate: comparison.startDate,
              endDate: comparison.endDate,
            },
          }
        : {}),
    },
  };
};

const parseList = (value) => {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === "string") {
    return value
      .split(/[,\n]/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
};

const parseGa4FilterInput = (raw) => {
  if (raw == null || raw === "") return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      return parseGa4FilterInput(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw;
};

const ga4FilterExpression = (filter) => {
  if (!filter || typeof filter !== "object") return null;
  const field = String(filter.field || "").trim();
  const op = String(filter.operator || "equals");
  if (!field) return null;
  if (filter.kind === "metric") {
    const value = Number(filter.value);
    const to = Number(filter.valueTo);
    const numeric = { filter: { fieldName: field } };
    if (op === "between") {
      numeric.filter.numericFilter = {
        operation: "BETWEEN",
        value: { doubleValue: value },
        value2: { doubleValue: to },
      };
    } else {
      const map = {
        equals: "EQUAL",
        gt: "GREATER_THAN",
        lt: "LESS_THAN",
      };
      numeric.filter.numericFilter = {
        operation: map[op] || "EQUAL",
        value: { doubleValue: value },
      };
    }
    return numeric;
  }
  if (op === "inList") {
    return {
      filter: {
        fieldName: field,
        inListFilter: {
          values: parseList(filter.value),
          caseSensitive: false,
        },
      },
    };
  }
  return {
    filter: {
      fieldName: field,
      stringFilter: {
        matchType:
          op === "contains"
            ? "CONTAINS"
            : op === "beginsWith"
              ? "BEGINS_WITH"
              : "EXACT",
        value: String(filter.value ?? ""),
        caseSensitive: false,
      },
    },
  };
};

const ga4Report = async (node, context, item) => {
  const data = node.data || {};
  const credentialId = requireCredential(data, "Google Analytics");
  let propertyId = String(expr(data.propertyId, context, item) || "").trim();
  if (!propertyId) throw new Error("Google Analytics property ID is required");
  if (!propertyId.startsWith("properties/")) {
    if (!/^\d+$/.test(propertyId)) {
      throw new Error("Property ID must be numeric or properties/{id}");
    }
    propertyId = `properties/${propertyId}`;
  }
  const ranges = resolvePrimaryAndComparison(data, {
    startDate: expr(data.startDate, context, item),
    endDate: expr(data.endDate, context, item),
    comparisonStartDate: expr(data.comparisonStartDate, context, item),
    comparisonEndDate: expr(data.comparisonEndDate, context, item),
  });
  const primary = ranges.dateRange;
  const comparison = ranges.comparison;
  const metrics = parseList(data.metrics).length
    ? parseList(data.metrics)
    : ["sessions", "totalUsers"];
  for (const m of metrics) {
    if (!GA4_METRICS.has(m) && !/^[a-zA-Z][a-zA-Z0-9]+$/.test(m)) {
      throw new Error(`Unsupported GA4 metric: ${m}`);
    }
  }
  const dimensions = parseList(data.dimensions);
  for (const d of dimensions) {
    if (!GA4_DIMENSIONS.has(d) && !/^[a-zA-Z][a-zA-Z0-9]+$/.test(d)) {
      throw new Error(`Unsupported GA4 dimension: ${d}`);
    }
  }
  const limit = data.returnAll
    ? GA4_ROW_MAX
    : Math.min(Math.max(Number(data.limit) || 100, 1), GA4_ROW_MAX);

  const buildBody = (range) => {
    const body = {
      dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
      metrics: metrics.map((name) => ({ name })),
      limit,
    };
    if (dimensions.length) {
      body.dimensions = dimensions.map((name) => ({ name }));
    }

    const dimFilterRaw = parseGa4FilterInput(data.dimensionFilter);
    const dimFilter = ga4FilterExpression(dimFilterRaw);
    if (dimFilter) body.dimensionFilter = dimFilter;

    const metFilterRaw = parseGa4FilterInput(data.metricFilter);
    const metFilter = ga4FilterExpression(
      metFilterRaw ? { ...metFilterRaw, kind: "metric" } : null
    );
    if (metFilter) body.metricFilter = metFilter;

    const orderByField = String(data.orderByField || "").trim();
    if (orderByField) {
      const desc = data.orderDirection !== "ascending";
      if (metrics.includes(orderByField)) {
        body.orderBys = [{ metric: { metricName: orderByField }, desc }];
      } else if (dimensions.includes(orderByField)) {
        body.orderBys = [{ dimension: { dimensionName: orderByField }, desc }];
      } else {
        throw new Error(
          "Order by must be one of the selected metrics or dimensions"
        );
      }
    }
    return body;
  };

  const fetchPeriodItems = async (range, period) => {
    const body = buildBody(range);
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_ga4",
      url: `https://analyticsdata.googleapis.com/v1beta/${propertyId}:runReport`,
      method: "POST",
      body,
      timeoutMs: Number(data.timeoutMs) || 25000,
    });

    const headerDims = (res.body?.dimensionHeaders || []).map((h) => h.name);
    const headerMets = (res.body?.metricHeaders || []).map((h) => h.name);
    return (res.body?.rows || []).map((row) => {
      const json = {};
      (row.dimensionValues || []).forEach((v, i) => {
        json[headerDims[i] || `dimension${i}`] = v.value;
      });
      (row.metricValues || []).forEach((v, i) => {
        const name = headerMets[i] || `metric${i}`;
        const num = Number(v.value);
        json[name] = Number.isFinite(num) ? num : v.value;
      });
      return { json: tagPeriodRow(json, period, range) };
    });
  };

  let items;
  let primaryRowCount;
  let comparisonRowCount = 0;
  if (comparison.enabled) {
    const primaryItems = await fetchPeriodItems(primary, "primary");
    const comparisonItems = await fetchPeriodItems(
      { startDate: comparison.startDate, endDate: comparison.endDate },
      "comparison"
    );
    primaryRowCount = primaryItems.length;
    comparisonRowCount = comparisonItems.length;
    // Keep periods distinguishable — concatenate tagged sets, never merge metrics.
    items = [...primaryItems, ...comparisonItems];
  } else {
    items = await fetchPeriodItems(primary, null);
    primaryRowCount = items.length;
  }

  return {
    items,
    output: {
      propertyId,
      startDate: primary.startDate,
      endDate: primary.endDate,
      rowCount: items.length,
      dateRange: {
        startDate: primary.startDate,
        endDate: primary.endDate,
        preset: primary.preset,
      },
      ...(comparison.enabled
        ? {
            comparison: {
              enabled: true,
              startDate: comparison.startDate,
              endDate: comparison.endDate,
              primaryRowCount,
              comparisonRowCount,
            },
          }
        : {}),
    },
    resolved: {
      credentialId,
      propertyId,
      metrics,
      dimensions,
      startDate: primary.startDate,
      endDate: primary.endDate,
      dateRange: {
        startDate: primary.startDate,
        endDate: primary.endDate,
        preset: primary.preset,
      },
      limit,
      ...(comparison.enabled
        ? {
            comparison: {
              enabled: true,
              startDate: comparison.startDate,
              endDate: comparison.endDate,
            },
          }
        : {}),
    },
  };
};

const getBinaryPart = (item, property) => {
  const key = String(property || "data").replace(/^binary\./, "");
  const bin = item && typeof item === "object" ? item.binary : null;
  if (!bin || typeof bin !== "object") return null;
  return bin[key] || bin.data || null;
};

const assertNoFilesystemPath = (value) => {
  if (typeof value === "string" && (/^[A-Za-z]:\\/.test(value) || value.startsWith("/") || value.includes(".."))) {
    throw new Error("Gmail attachments must use WorkflowItem binary, not filesystem paths");
  }
};

const buildRfc822 = ({
  to,
  cc,
  bcc,
  replyTo,
  fromName,
  subject,
  text,
  html,
  attachments,
  inReplyTo,
  references,
}) => {
  const crypto = require("crypto");
  const boundary = `opsai_${crypto.randomBytes(10).toString("hex")}`;
  const headers = [];
  headers.push(`To: ${to}`);
  if (cc) headers.push(`Cc: ${cc}`);
  if (bcc) headers.push(`Bcc: ${bcc}`);
  if (replyTo) headers.push(`Reply-To: ${replyTo}`);
  if (fromName) headers.push(`From: ${fromName}`);
  headers.push(`Subject: ${subject || ""}`);
  if (inReplyTo) headers.push(`In-Reply-To: ${inReplyTo}`);
  if (references) headers.push(`References: ${references}`);
  headers.push("MIME-Version: 1.0");

  const parts = [];
  if (html) {
    parts.push(
      `--${boundary}\r\nContent-Type: text/html; charset="UTF-8"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${html}\r\n`
    );
  }
  if (text || !html) {
    parts.push(
      `--${boundary}\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${text || ""}\r\n`
    );
  }
  for (const att of attachments || []) {
    const fileName = att.fileName || "attachment";
    const mime = att.mimeType || "application/octet-stream";
    const data = att.data || "";
    parts.push(
      `--${boundary}\r\nContent-Type: ${mime}; name="${fileName}"\r\nContent-Disposition: attachment; filename="${fileName}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${data}\r\n`
    );
  }
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  return `${headers.join("\r\n")}\r\n\r\n${parts.join("")}--${boundary}--`;
};

const toBase64Url = (str) =>
  Buffer.from(str, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");

const collectAttachments = (item, data) => {
  const prop = data.binaryProperty || data.attachmentProperty || "data";
  assertNoFilesystemPath(prop);
  assertNoFilesystemPath(data.attachmentPath || "");
  if (!data.attachBinary && !data.binaryProperty && !item?.binary) return [];
  if (!item?.binary && (data.attachBinary || data.binaryProperty)) {
    throw new Error("Gmail attachment is missing — no WorkflowItem binary found");
  }
  const part = getBinaryPart(item, prop);
  if (!part) {
    if (data.attachBinary || data.binaryProperty) {
      throw new Error("Gmail attachment is missing — binary property not found");
    }
    return [];
  }
  const dataB64 = part.data || part.content || "";
  if (!dataB64) {
    throw new Error("Gmail attachment is missing binary content");
  }
  const bytes = Buffer.from(String(dataB64), "base64");
  if (bytes.length > GMAIL_ATTACH_MAX_BYTES) {
    throw new Error("Gmail attachment exceeds the 10 MB limit");
  }
  return [
    {
      fileName: part.fileName || "attachment",
      mimeType: part.mimeType || "application/octet-stream",
      data: String(dataB64),
    },
  ];
};

const gmailMessageSummary = (msg) => ({
  id: msg.id || null,
  threadId: msg.threadId || null,
  labelIds: Array.isArray(msg.labelIds) ? msg.labelIds : [],
});

const headerMap = (payload) => {
  const out = {};
  for (const h of payload?.headers || []) {
    if (h.name) out[String(h.name).toLowerCase()] = h.value;
  }
  return out;
};

const decodeBody = (payload) => {
  const walk = (p) => {
    if (!p) return { text: "", html: "" };
    if (p.body?.data) {
      const text = Buffer.from(String(p.body.data).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
      const mime = String(p.mimeType || "");
      if (mime.includes("html")) return { text: "", html: text };
      return { text, html: "" };
    }
    let text = "";
    let html = "";
    for (const part of p.parts || []) {
      const inner = walk(part);
      text += inner.text;
      html += inner.html;
    }
    return { text, html };
  };
  return walk(payload);
};

const gmailSendLike = async (node, context, item, reply = {}) => {
  const data = node.data || {};
  const credentialId = requireCredential(data);
  const to = String(reply.to || expr(data.to, context, item) || "").trim();
  if (!to) throw new Error("Gmail Send requires a recipient (To)");
  const subject = String(reply.subject || expr(data.subject, context, item) || "");
  const emailType = String(data.emailType || "text");
  const message = emailBody(expr(data.message || data.text || data.html, context, item));
  const attachments = collectAttachments(item, data);
  const raw = toBase64Url(
    buildRfc822({
      to,
      cc: expr(data.cc, context, item) || undefined,
      bcc: expr(data.bcc, context, item) || undefined,
      replyTo: expr(data.replyTo, context, item) || undefined,
      fromName: expr(data.senderName, context, item) || undefined,
      subject,
      text: emailType === "html" ? "" : message,
      html: emailType === "html" ? message : "",
      attachments,
      inReplyTo: reply.inReplyTo,
      references: reply.references,
    })
  );
  const body = { raw };
  if (reply.threadId) body.threadId = reply.threadId;
  const res = await googleApiRequest({
    credentialId,
    workspaceId: context.workspaceId,
    requiredType: "google_gmail",
    url: "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    method: "POST",
    body,
    timeoutMs: Number(data.timeoutMs) || 25000,
  });
  return {
    items: [{ json: gmailMessageSummary(res.body || {}) }],
    output: gmailMessageSummary(res.body || {}),
    resolved: { credentialId, to, emailType, attached: attachments.length > 0 },
  };
};

const gmailGet = async (node, context, item) => {
  const data = node.data || {};
  const credentialId = requireCredential(data);
  const id = String(expr(data.messageId || data.id, context, item) || "").trim();
  if (!id) throw new Error("Message id is required");
  const wantBody = data.includeBody === true || data.simple === false || data.simple === "false";
  const format = wantBody ? "full" : "metadata";
  const metaHeaders = ["From", "To", "Cc", "Subject", "Date", "Message-ID", "References", "Reply-To"]
    .map((name) => `metadataHeaders=${encodeURIComponent(name)}`)
    .join("&");
  const res = await googleApiRequest({
    credentialId,
    workspaceId: context.workspaceId,
    requiredType: "google_gmail",
    url: `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=${format}${
      format === "metadata" ? `&${metaHeaders}` : ""
    }`,
    method: "GET",
    timeoutMs: Number(data.timeoutMs) || 25000,
  });
  const msg = res.body || {};
  const headers = headerMap(msg.payload);
  const bodies = wantBody ? decodeBody(msg.payload) : { text: "", html: "" };
  const json = {
    ...gmailMessageSummary(msg),
    from: headers.from || "",
    to: headers.to || "",
    cc: headers.cc || "",
    subject: headers.subject || "",
    date: headers.date || "",
    snippet: msg.snippet || "",
    messageIdHeader: headers["message-id"] || "",
    references: headers.references || "",
    replyToAddress: headers["reply-to"] || "",
    ...(wantBody ? { body: bodies.html || bodies.text } : {}),
    attachmentMetadata: (msg.payload?.parts || [])
      .filter((p) => p.filename)
      .map((p) => ({ fileName: p.filename, mimeType: p.mimeType, size: p.body?.size || 0 })),
  };
  return {
    items: [{ json }],
    output: json,
    resolved: { credentialId, messageId: id },
  };
};

const gmailSearchDate = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}/${iso[2]}/${iso[3]}`;
  const slash = raw.match(/^(\d{4})\/(\d{2})\/(\d{2})/);
  if (slash) return `${slash[1]}/${slash[2]}/${slash[3]}`;
  return raw.replace(/\s+/g, "");
};

const quoteGmailTerm = (value) => {
  const text = String(value || "").trim();
  if (!text) return "";
  return /[\s:]/.test(text) ? `"${text.replace(/"/g, "")}"` : text;
};

const buildGmailListQuery = (data, context, item) => {
  const parts = [];
  const q = String(expr(data.q || data.query, context, item) || "").trim();
  if (q) parts.push(q);
  const sender = String(expr(data.sender || data.from, context, item) || "").trim();
  if (sender) parts.push(`from:${quoteGmailTerm(sender)}`);
  const readStatus = String(data.readStatus || "any");
  if (readStatus === "unread") parts.push("is:unread");
  if (readStatus === "read") parts.push("is:read");
  const after = gmailSearchDate(expr(data.receivedAfter, context, item));
  const before = gmailSearchDate(expr(data.receivedBefore, context, item));
  if (after) parts.push(`after:${after}`);
  if (before) parts.push(`before:${before}`);
  for (const label of parseLabelList(data.labelIds, context, item)) {
    parts.push(`label:${quoteGmailTerm(label)}`);
  }
  return parts.join(" ").trim();
};

const gmailList = async (node, context, item, resource = "messages") => {
  const data = node.data || {};
  const credentialId = requireCredential(data);
  const limit = data.returnAll
    ? GMAIL_LIST_MAX
    : Math.min(Math.max(Number(data.limit) || 10, 1), GMAIL_LIST_MAX);
  const q = resource === "messages" ? buildGmailListQuery(data, context, item) : String(expr(data.q || data.query, context, item) || "").trim();
  const items = [];
  let pageToken = "";
  const path =
    resource === "threads"
      ? "threads"
      : resource === "drafts"
        ? "drafts"
        : resource === "labels"
          ? "labels"
          : "messages";
  if (path === "labels") {
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: "https://gmail.googleapis.com/gmail/v1/users/me/labels",
      method: "GET",
    });
    const labels = (res.body?.labels || []).slice(0, limit).map((l) => ({
      json: { id: l.id, name: l.name, type: l.type },
    }));
    return { items: labels, output: { count: labels.length }, resolved: { credentialId } };
  }
  while (items.length < limit) {
    const params = new URLSearchParams({ maxResults: String(Math.min(limit - items.length, 50)) });
    if (q && path !== "drafts") params.set("q", q);
    if (path === "messages" && (data.includeSpamTrash === true || data.includeSpamTrash === "true")) {
      params.set("includeSpamTrash", "true");
    }
    if (pageToken) params.set("pageToken", pageToken);
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: `https://gmail.googleapis.com/gmail/v1/users/me/${path}?${params}`,
      method: "GET",
    });
    const batch =
      path === "threads"
        ? res.body?.threads || []
        : path === "drafts"
          ? res.body?.drafts || []
          : res.body?.messages || [];
    for (const row of batch) {
      items.push({
        json:
          path === "drafts"
            ? { id: row.id, message: gmailMessageSummary(row.message || {}) }
            : gmailMessageSummary(row),
      });
      if (items.length >= limit) break;
    }
    pageToken = res.body?.nextPageToken || "";
    if (!pageToken || !data.returnAll) break;
  }
  const simple = data.simple !== false && data.simple !== "false";
  if (path === "messages" && !simple && items.length) {
    const detailed = [];
    for (const row of items) {
      const got = await gmailGet(
        { ...node, data: { ...data, messageId: row.json?.id, simple: false, includeBody: true } },
        context,
        item
      );
      detailed.push(got.items[0]);
    }
    return {
      items: detailed,
      output: { count: detailed.length },
      resolved: { credentialId, limit, q, simple: false },
    };
  }
  return {
    items,
    output: { count: items.length },
    resolved: { credentialId, limit, q },
  };
};

const gmailModify = async (node, context, item, add, remove) => {
  const data = node.data || {};
  const credentialId = requireCredential(data);
  const id = String(expr(data.messageId || data.id, context, item) || "").trim();
  if (!id) throw new Error("Message id is required");
  const res = await googleApiRequest({
    credentialId,
    workspaceId: context.workspaceId,
    requiredType: "google_gmail",
    url: `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}/modify`,
    method: "POST",
    body: { addLabelIds: add, removeLabelIds: remove },
  });
  return {
    items: [{ json: gmailMessageSummary(res.body || { id }) }],
    output: gmailMessageSummary(res.body || { id }),
    resolved: { credentialId, messageId: id },
  };
};

const gmailDelete = async (node, context, item) => {
  const data = node.data || {};
  const credentialId = requireCredential(data);
  const id = String(expr(data.messageId || data.id, context, item) || "").trim();
  if (!id) throw new Error("Message id is required");
  await googleApiRequest({
    credentialId,
    workspaceId: context.workspaceId,
    requiredType: "google_gmail",
    url: `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}`,
    method: "DELETE",
  });
  return {
    items: [{ json: { id, deleted: true } }],
    output: { id, deleted: true },
    resolved: { credentialId, messageId: id },
  };
};

const parseLabelList = (value, context, item) =>
  parseList(expr(value, context, item)).filter(Boolean);

const runGmail = async (node, context, item) => {
  const data = node.data || {};
  const resource = String(data.resource || "message");
  const operation = String(data.operation || "send");
  if (resource === "message" && operation === "send") return gmailSendLike(node, context, item);
  if (resource === "message" && operation === "reply") {
    const id = String(expr(data.messageId, context, item) || "").trim();
    if (!id) throw new Error("Reply requires messageId");
    const got = await gmailGet(
      { ...node, data: { ...data, messageId: id, simple: true, includeBody: false } },
      context,
      item
    );
    const original = got.output || {};
    const messageIdHeader = original.messageIdHeader || "";
    const priorRefs = original.references || "";
    const references = [priorRefs, messageIdHeader].filter(Boolean).join(" ").trim();
    const senderOnly = data.replyToSenderOnly === true || data.replyToSenderOnly === "true";
    const to = senderOnly
      ? original.replyToAddress || original.from || ""
      : String(expr(data.to, context, item) || "").trim() || original.replyToAddress || original.from || "";
    const subjectRaw = String(expr(data.subject, context, item) || "").trim();
    const subject = subjectRaw || (original.subject ? `Re: ${original.subject}` : "");
    return gmailSendLike(node, context, item, {
      to,
      subject,
      threadId: original.threadId,
      inReplyTo: messageIdHeader || undefined,
      references: references || undefined,
    });
  }
  if (resource === "message" && operation === "get") return gmailGet(node, context, item);
  if (resource === "message" && operation === "getAll") return gmailList(node, context, item, "messages");
  if (resource === "message" && operation === "delete") return gmailDelete(node, context, item);
  if (resource === "message" && operation === "markRead") {
    return gmailModify(node, context, item, [], ["UNREAD"]);
  }
  if (resource === "message" && operation === "markUnread") {
    return gmailModify(node, context, item, ["UNREAD"], []);
  }
  if (resource === "message" && operation === "addLabels") {
    return gmailModify(node, context, item, parseLabelList(data.labelIds, context, item), []);
  }
  if (resource === "message" && operation === "removeLabels") {
    return gmailModify(node, context, item, [], parseLabelList(data.labelIds, context, item));
  }
  if (resource === "draft" && operation === "create") {
    const credentialId = requireCredential(data);
    const to = String(expr(data.to, context, item) || "").trim();
    const raw = toBase64Url(
      buildRfc822({
        to,
        subject: expr(data.subject, context, item) || "",
        text: emailBody(expr(data.message, context, item)),
      })
    );
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: "https://gmail.googleapis.com/gmail/v1/users/me/drafts",
      method: "POST",
      body: { message: { raw } },
    });
    return {
      items: [{ json: { id: res.body?.id, message: gmailMessageSummary(res.body?.message || {}) } }],
      output: { id: res.body?.id },
      resolved: { credentialId },
    };
  }
  if (resource === "draft" && operation === "get") {
    const credentialId = requireCredential(data);
    const id = String(expr(data.draftId || data.id, context, item) || "").trim();
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: `https://gmail.googleapis.com/gmail/v1/users/me/drafts/${encodeURIComponent(id)}`,
      method: "GET",
    });
    return {
      items: [{ json: { id: res.body?.id, message: gmailMessageSummary(res.body?.message || {}) } }],
      output: { id: res.body?.id },
      resolved: { credentialId },
    };
  }
  if (resource === "draft" && operation === "getAll") return gmailList(node, context, item, "drafts");
  if (resource === "draft" && operation === "delete") {
    const credentialId = requireCredential(data);
    const id = String(expr(data.draftId || data.id, context, item) || "").trim();
    await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: `https://gmail.googleapis.com/gmail/v1/users/me/drafts/${encodeURIComponent(id)}`,
      method: "DELETE",
    });
    return { items: [{ json: { id, deleted: true } }], output: { id, deleted: true }, resolved: { credentialId } };
  }
  if (resource === "label" && operation === "create") {
    const credentialId = requireCredential(data);
    const name = String(expr(data.labelName || data.name, context, item) || "").trim();
    if (!name) throw new Error("Label name is required");
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: "https://gmail.googleapis.com/gmail/v1/users/me/labels",
      method: "POST",
      body: {
        name,
        labelListVisibility: data.labelListVisibility || "labelShow",
        messageListVisibility: data.messageListVisibility || "show",
      },
    });
    return {
      items: [{ json: { id: res.body?.id, name: res.body?.name } }],
      output: { id: res.body?.id, name: res.body?.name },
      resolved: { credentialId },
    };
  }
  if (resource === "label" && operation === "get") {
    const credentialId = requireCredential(data);
    const id = String(expr(data.labelId || data.id, context, item) || "").trim();
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: `https://gmail.googleapis.com/gmail/v1/users/me/labels/${encodeURIComponent(id)}`,
      method: "GET",
    });
    return {
      items: [{ json: { id: res.body?.id, name: res.body?.name, type: res.body?.type } }],
      output: res.body,
      resolved: { credentialId },
    };
  }
  if (resource === "label" && operation === "getAll") return gmailList(node, context, item, "labels");
  if (resource === "label" && operation === "delete") {
    const credentialId = requireCredential(data);
    const id = String(expr(data.labelId || data.id, context, item) || "").trim();
    await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: `https://gmail.googleapis.com/gmail/v1/users/me/labels/${encodeURIComponent(id)}`,
      method: "DELETE",
    });
    return { items: [{ json: { id, deleted: true } }], output: { id, deleted: true }, resolved: { credentialId } };
  }
  if (resource === "thread" && operation === "get") {
    const credentialId = requireCredential(data);
    const id = String(expr(data.threadId || data.id, context, item) || "").trim();
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(id)}?format=metadata`,
      method: "GET",
    });
    return {
      items: [{ json: { id: res.body?.id, historyId: res.body?.historyId, messages: (res.body?.messages || []).map(gmailMessageSummary) } }],
      output: { id: res.body?.id },
      resolved: { credentialId },
    };
  }
  if (resource === "thread" && operation === "getAll") return gmailList(node, context, item, "threads");
  if (resource === "thread" && operation === "reply") {
    return gmailSendLike(node, context, item, {
      threadId: String(expr(data.threadId, context, item) || ""),
    });
  }
  if (resource === "thread" && (operation === "trash" || operation === "untrash")) {
    const credentialId = requireCredential(data);
    const id = String(expr(data.threadId || data.id, context, item) || "").trim();
    const verb = operation === "trash" ? "trash" : "untrash";
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(id)}/${verb}`,
      method: "POST",
      body: {},
    });
    return {
      items: [{ json: { id: res.body?.id || id, [verb]: true } }],
      output: { id: res.body?.id || id },
      resolved: { credentialId },
    };
  }
  if (resource === "thread" && (operation === "addLabels" || operation === "removeLabels")) {
    const credentialId = requireCredential(data);
    const id = String(expr(data.threadId || data.id, context, item) || "").trim();
    const labels = parseLabelList(data.labelIds, context, item);
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_gmail",
      url: `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(id)}/modify`,
      method: "POST",
      body:
        operation === "addLabels"
          ? { addLabelIds: labels }
          : { removeLabelIds: labels },
    });
    return {
      items: [{ json: { id: res.body?.id || id, labelIds: res.body?.labelIds || [] } }],
      output: { id: res.body?.id || id },
      resolved: { credentialId },
    };
  }
  throw new Error(`Unsupported Gmail ${resource}/${operation}`);
};

/** 0-based column index → A1 column letters (0 → A, 25 → Z, 26 → AA). */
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

/** A1 column letters → 0-based index (A → 0, Z → 25, AA → 26). */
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
 * Parse Sheets updatedRange / A1 into { startCol, startRow, endCol, endRow }.
 * Handles sheet titles with spaces/quotes: 'Sales BD 2026'!A2:U14
 */
const parseA1Range = (a1) => {
  const raw = String(a1 || "").trim();
  const bang = raw.lastIndexOf("!");
  const cellPart = bang >= 0 ? raw.slice(bang + 1) : raw;
  const m = cellPart.match(
    /^\$?([A-Za-z]+)\$?(\d+)(?::\$?([A-Za-z]+)?\$?(\d+)?)?$/
  );
  if (!m) return null;
  return {
    startCol: letterToColumnIndex(m[1]),
    startRow: Number(m[2]),
    endCol: letterToColumnIndex(m[3] || m[1]),
    endRow: Number(m[4] || m[2]),
  };
};

/**
 * Last 0-based row index in `values` that has any non-empty cell.
 * Does NOT use spreadsheet grid rowCount / formatting-only extent.
 */
const findLastOccupiedRowIndex = (values) => {
  const rows = Array.isArray(values) ? values : [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i] || [];
    if (
      row.some((c) => {
        if (c == null) return false;
        if (typeof c === "object") return true; // formula / extended value
        return String(c).trim() !== "";
      })
    ) {
      return i;
    }
  }
  return -1;
};

/**
 * Trim trailing blank header cells. Never invent "colN" / "Column N" labels.
 * Preserves interior blanks so column indexes stay aligned to the sheet.
 */
const sanitizeSheetHeaders = (row) => {
  const cells = Array.isArray(row) ? row.map((h) => normalizeHeaderName(h)) : [];
  let end = cells.length;
  while (end > 0 && !cells[end - 1]) end -= 1;
  return cells.slice(0, end);
};

const isSyntheticHeaderLabel = (value) =>
  /^col\d+$/i.test(String(value || "").trim()) ||
  /^column\s*\d+$/i.test(String(value || "").trim());

/** First column index from a values range like A:Z, C1:Z, or Sheet!B:D. */
const resolveRangeStartColIndex = (rangePart) => {
  const cell = String(rangePart || "")
    .trim()
    .split("!")
    .pop();
  const m = String(cell || "").match(/^\$?([A-Za-z]+)/);
  return m ? letterToColumnIndex(m[1]) : 0;
};

/**
 * Resolve sheetId + gridProperties for capacity checks (M13.2.5B).
 * Never logs cell contents — metadata only.
 */
const resolveSheetGridProperties = async ({
  credentialId,
  workspaceId,
  spreadsheetId,
  sheet,
}) => {
  const res = await googleApiRequest({
    credentialId,
    workspaceId,
    requiredType: "google_sheets",
    url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=sheets.properties(sheetId%2Ctitle%2CgridProperties)`,
    method: "GET",
  });
  const sheets = Array.isArray(res.body?.sheets) ? res.body.sheets : [];
  const wanted = String(sheet || "")
    .trim()
    .toLowerCase();
  let props = null;
  if (wanted) {
    const hit = sheets.find(
      (s) =>
        String(s?.properties?.title || "")
          .trim()
          .toLowerCase() === wanted
    );
    props = hit?.properties || null;
  }
  if (!props && sheets.length === 1) {
    props = sheets[0]?.properties || null;
  }
  if (!props && !wanted && sheets.length) {
    props = sheets[0]?.properties || null;
  }
  if (!props) {
    const err = new Error(
      "Google Sheets spreadsheet or tab was not found. Check the spreadsheet ID and sheet name."
    );
    err.code = "GOOGLE_SHEETS_TAB_NOT_FOUND";
    throw err;
  }
  const grid = props.gridProperties || {};
  return {
    sheetId: Number(props.sheetId),
    title: String(props.title || ""),
    rowCount: Number(grid.rowCount) || 0,
    columnCount: Number(grid.columnCount) || 0,
  };
};

/**
 * Expand sheet grid via AppendDimension when an explicit PUT would exceed
 * current row/column capacity. Never shrinks. Only expands required dims.
 */
const ensureSheetGridCapacity = async ({
  credentialId,
  workspaceId,
  spreadsheetId,
  sheet,
  requiredRows,
  requiredCols,
  diagBase = {},
  expectedRange = null,
}) => {
  const needRows = Math.max(0, Math.ceil(Number(requiredRows) || 0));
  const needCols = Math.max(0, Math.ceil(Number(requiredCols) || 0));
  const meta = await resolveSheetGridProperties({
    credentialId,
    workspaceId,
    spreadsheetId,
    sheet,
  });
  logSheets("grid_capacity_checked", {
    ...diagBase,
    expectedRange,
    sheetId: meta.sheetId,
    rowCount: meta.rowCount,
    columnCount: meta.columnCount,
    requiredRows: needRows,
    requiredCols: needCols,
  });
  const addedRows = Math.max(0, needRows - meta.rowCount);
  const addedCols = Math.max(0, needCols - meta.columnCount);
  if (!addedRows && !addedCols) {
    return {
      expanded: false,
      ...meta,
      requiredRows: needRows,
      requiredCols: needCols,
      addedRows: 0,
      addedCols: 0,
    };
  }
  logSheets("grid_expansion_required", {
    ...diagBase,
    expectedRange,
    sheetId: meta.sheetId,
    rowCount: meta.rowCount,
    columnCount: meta.columnCount,
    requiredRows: needRows,
    requiredCols: needCols,
    addedRows,
    addedCols,
  });
  logSheets("grid_expansion_started", {
    ...diagBase,
    expectedRange,
    sheetId: meta.sheetId,
    addedRows,
    addedCols,
  });
  const requests = [];
  if (addedRows > 0) {
    requests.push({
      appendDimension: {
        sheetId: meta.sheetId,
        dimension: "ROWS",
        length: addedRows,
      },
    });
  }
  if (addedCols > 0) {
    requests.push({
      appendDimension: {
        sheetId: meta.sheetId,
        dimension: "COLUMNS",
        length: addedCols,
      },
    });
  }
  try {
    await googleApiRequest({
      credentialId,
      workspaceId,
      requiredType: "google_sheets",
      url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}:batchUpdate`,
      method: "POST",
      body: { requests },
    });
  } catch (err) {
    logSheets("grid_expansion_failed", {
      ...diagBase,
      expectedRange,
      sheetId: meta.sheetId,
      rowCount: meta.rowCount,
      columnCount: meta.columnCount,
      requiredRows: needRows,
      requiredCols: needCols,
      addedRows,
      addedCols,
      httpStatus: err.providerStatus || err.statusCode || null,
      googleReason: err.googleReason || null,
      googleMessage: err.googleMessage || null,
      reason: err.message || "grid_expansion_failed",
      code: err.code || "GOOGLE_SHEETS_GRID_EXPAND_FAILED",
    });
    if (
      err.providerStatus === 400 &&
      !/expand|grid|capacity|protect|permission/i.test(String(err.message || ""))
    ) {
      err.message =
        "Google Sheets could not expand the sheet grid. Check permissions and spreadsheet limits, then retry.";
    }
    throw err;
  }
  const next = {
    expanded: true,
    sheetId: meta.sheetId,
    title: meta.title,
    rowCount: meta.rowCount + addedRows,
    columnCount: meta.columnCount + addedCols,
    requiredRows: needRows,
    requiredCols: needCols,
    addedRows,
    addedCols,
  };
  logSheets("grid_expansion_completed", {
    ...diagBase,
    expectedRange,
    ...next,
  });
  return next;
};

/**
 * Explicit append after the last occupied row in the intended table columns,
 * starting at startColIndex (usually 0 = column A). Avoids values.append
 * logical-table detection that jumps empty gaps or shifts horizontally.
 */
const appendRowsAtTableEnd = async ({
  credentialId,
  workspaceId,
  spreadsheetId,
  sheet,
  existingValues,
  values,
  startColIndex = 0,
  valueInputMode,
  expectedStartColIndex = 0,
  diagBase = {},
  numberFormats = [],
}) => {
  const matrix = Array.isArray(values) ? values : [];
  if (!matrix.length) {
    return { updatedRange: null, appended: 0, nextRow: null };
  }
  const width = Math.max(...matrix.map((r) => (r || []).length), 1);
  const lastIdx = findLastOccupiedRowIndex(existingValues);
  const nextRow = lastIdx + 2; // 0-based index → next 1-based sheet row
  const startCol = columnIndexToLetter(startColIndex);
  const endCol = columnIndexToLetter(startColIndex + width - 1);
  const endRow = nextRow + matrix.length - 1;
  const destRange = sheet
    ? `${sheet}!${startCol}${nextRow}:${endCol}${endRow}`
    : `${startCol}${nextRow}:${endCol}${endRow}`;
  const requiredRows = endRow;
  const requiredCols = startColIndex + width;

  // Refuse to clobber non-empty cells in the destination window.
  // existingValues are already scoped to the configured fetch range, so column
  // indexes are relative (0 = first column of that range), while destRange uses
  // absolute sheet columns via startColIndex.
  for (let r = 0; r < matrix.length; r += 1) {
    const existing = existingValues[nextRow - 1 + r] || [];
    for (let c = 0; c < width; c += 1) {
      const cell = existing[c];
      const occupied =
        cell != null &&
        (typeof cell === "object" || String(cell).trim() !== "");
      if (occupied) {
        const err = new Error(
          `Google Sheets write blocked: destination ${destRange} would overwrite existing values or formulas. Resolve the sheet layout or choose a clear append area.`
        );
        err.code = "GOOGLE_SHEETS_OVERWRITE_GUARD";
        err.details = {
          destRange,
          row: nextRow + r,
          absoluteCol: startColIndex + c,
        };
        throw err;
      }
    }
  }

  const capacity = await ensureSheetGridCapacity({
    credentialId,
    workspaceId,
    spreadsheetId,
    sheet,
    requiredRows,
    requiredCols,
    diagBase,
    expectedRange: destRange,
  });

  let res;
  try {
    res = await googleApiRequest({
      credentialId,
      workspaceId,
      requiredType: "google_sheets",
      url: `${sheetsValuesUrl(spreadsheetId, destRange)}?valueInputOption=${encodeURIComponent(valueInputMode)}`,
      method: "PUT",
      body: {
        values: matrix.map((row) =>
          (row || []).map((c) => toSheetCell(c, { valueInputMode }))
        ),
      },
    });
  } catch (err) {
    logSheets("write_failed", {
      ...diagBase,
      expectedRange: destRange,
      rowCount: capacity.rowCount,
      columnCount: capacity.columnCount,
      requiredRows,
      requiredCols,
      httpStatus: err.providerStatus || err.statusCode || null,
      googleReason: err.googleReason || null,
      googleMessage: err.googleMessage || null,
      reason: err.message || "write_failed",
      code: err.code || "GOOGLE_SHEETS_WRITE_FAILED",
    });
    throw err;
  }

  const updatedRange =
    res.body?.updatedRange ||
    res.body?.updates?.updatedRange ||
    destRange;
  const parsed = parseA1Range(updatedRange);
  if (
    parsed &&
    Number(parsed.startCol) !== Number(expectedStartColIndex)
  ) {
    const err = new Error(
      `Google Sheets write integrity failure: expected append to start at column ${columnIndexToLetter(expectedStartColIndex)}, but provider wrote ${updatedRange}. No further automatic shifting will be treated as success.`
    );
    err.code = "GOOGLE_SHEETS_WRITE_ALIGNMENT";
    err.details = {
      expectedStartColIndex,
      actualStartColIndex: parsed.startCol,
      expectedRange: destRange,
      updatedRange,
    };
    throw err;
  }

  if (Array.isArray(numberFormats) && numberFormats.length) {
    try {
      await applySheetNumberFormats({
        credentialId,
        workspaceId,
        spreadsheetId,
        sheet,
        startRow: nextRow,
        endRow,
        formats: numberFormats,
        diagBase,
      });
    } catch (err) {
      // Values already written — do not fail the append for format-only errors.
      logSheets("write_failed", {
        ...diagBase,
        expectedRange: destRange,
        reason: err.message || "number_format_failed",
        code: err.code || "GOOGLE_SHEETS_NUMBER_FORMAT",
        httpStatus: err.providerStatus || err.statusCode || null,
      });
    }
  }

  return {
    updatedRange,
    appended: matrix.length,
    nextRow,
    destRange,
    capacity,
    providerBody: {
      updatedCells: res.body?.updatedCells ?? null,
      updatedRows: res.body?.updatedRows ?? null,
    },
  };
};

const sheetsValuesUrl = (spreadsheetId, range) =>
  `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`;

const rowsFromMatrix = (values, hasHeaderRow) => {
  const matrix = Array.isArray(values) ? values : [];
  if (!hasHeaderRow) {
    return matrix.map((row) => {
      const json = {};
      (row || []).forEach((cell, i) => {
        json[`col${i + 1}`] = cell;
      });
      return { json };
    });
  }
  const headers = (matrix[0] || []).map((h, i) => String(h || `col${i + 1}`));
  return matrix.slice(1).map((row) => {
    const json = {};
    headers.forEach((h, i) => {
      json[h] = row?.[i] ?? "";
    });
    return { json };
  });
};

/** Resolve nested paths (author.name) without importing the full node runtime. */
const getPathValue = (source, path) => {
  if (source == null || path == null || path === "") return undefined;
  const text = String(path).trim();
  if (!text) return undefined;
  let cur = source;
  for (const part of text.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
};

const MAPPING_SOURCES = new Set(["field", "expression", "static", "blank"]);

const normalizeHeaderName = (value) => String(value == null ? "" : value).trim();

const normalizeHeaderKey = (value) =>
  normalizeHeaderName(value).replace(/\s+/g, " ").toLowerCase();

/**
 * Generic column map entries (universal — not LinkedIn-specific):
 * { header, source?: field|expression|static|blank, path?, expression?, staticValue? }
 * Legacy `{ header, path }` remains supported (source defaults to field).
 */
const parseColumnMappings = (raw) => {
  if (!raw) return [];
  let list = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const header = String(entry.header || entry.name || entry.key || "").trim();
    if (!header) continue;
    let source = String(entry.source || "").trim().toLowerCase();
    const path = String(entry.path || entry.field || "").trim();
    const expression = String(entry.expression || "").trim();
    const staticValue =
      entry.staticValue != null
        ? entry.staticValue
        : entry.static != null
          ? entry.static
          : undefined;
    if (!MAPPING_SOURCES.has(source)) {
      if (expression) source = "expression";
      else if (staticValue !== undefined && path === "") source = "static";
      else if (path) source = "field";
      else if (entry.value != null && !path) {
        // Legacy ambiguous `value` — treat as field path when string looks like a path.
        const legacy = String(entry.value || "").trim();
        if (legacy.includes("{{")) {
          source = "expression";
          out.push({
            header,
            source,
            path: "",
            expression: legacy,
            staticValue: undefined,
          });
          continue;
        }
        source = "field";
        out.push({
          header,
          source,
          path: legacy || header,
          expression: "",
          staticValue: undefined,
        });
        continue;
      } else {
        source = "blank";
      }
    }
    const valueFormat = normalizeValueFormat(
      entry.valueFormat || entry.format || "original"
    );
    const datePattern = normalizeDatePattern(
      entry.datePattern || entry.dateFormat || "YYYY-MM-DD"
    );
    const timezone = String(entry.timezone || entry.timeZone || "")
      .trim();
    out.push({
      header,
      source,
      path: source === "field" ? path || String(entry.value || "").trim() : path,
      expression: source === "expression" ? expression || path : expression,
      staticValue: source === "static" ? staticValue ?? "" : staticValue,
      valueFormat,
      datePattern,
      timezone,
    });
  }
  return out;
};

/**
 * Coerce values for Sheets cells: arrays → readable text, omit fabricating,
 * keep long IDs as strings, neutralize formula injection for USER_ENTERED.
 */
const toSheetCell = (
  value,
  {
    valueInputMode = "USER_ENTERED",
    trustedFormula = false,
    treatAsText = false,
  } = {}
) => {
  if (value == null) return "";
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    if (treatAsText && valueInputMode === "USER_ENTERED") {
      // Prevent Sheets from coercing leadId / serialNo into imprecise numbers.
      return `'${String(value)}`;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((v) => {
        if (v == null) return "";
        if (typeof v === "object") {
          // Prefer human phrase/label fields (matchedPhrases, categories).
          const phrase =
            v.phrase ||
            v.label ||
            v.name ||
            v.matchedText ||
            v.query ||
            null;
          if (phrase != null && String(phrase).trim()) return String(phrase).trim();
          return JSON.stringify(v);
        }
        return String(v);
      })
      .filter((s) => s !== "")
      .join(", ");
  }
  if (typeof value === "object") {
    // Nested objects without an explicit path are not auto-expanded.
    return "";
  }
  let text = String(value);
  // Preserve full text including newlines; neutralize formula-like prefixes
  // from external content. Date formatting uses numeric serials, not formulas.
  if (
    valueInputMode === "USER_ENTERED" &&
    !trustedFormula &&
    (treatAsText || /^[=+\-@\t\r]/.test(text))
  ) {
    if (!text.startsWith("'")) text = `'${text}`;
  }
  return text;
};

/**
 * Resolve one mapping cell. `present` is false when the incoming field was
 * absent (or blank source) so updates can preserve existing sheet values.
 */
/** Field values that must not clear existing sheet cells on update. */
const isAbsentFieldValue = (raw) => {
  if (raw === undefined || raw === null) return true;
  if (typeof raw === "string" && !String(raw).trim()) return true;
  if (Array.isArray(raw) && raw.length === 0) return true;
  return false;
};

const resolveWorkflowTimezone = (context = {}, mapping = {}) => {
  const explicit = String(mapping?.timezone || "").trim();
  if (explicit) return explicit;
  const fromCtx =
    context?.timezone ||
    context?.settings?.timezone ||
    context?.definition?.settings?.timezone ||
    context?.workflow?.timezone ||
    "";
  return String(fromCtx || "UTC").trim() || "UTC";
};

const applyMappingValueFormat = (
  raw,
  mapping,
  valueInputMode,
  context = {}
) => {
  const valueFormat = normalizeValueFormat(mapping?.valueFormat || "original");
  if (valueFormat === "original") {
    return {
      value: toSheetCell(raw, { valueInputMode }),
      present: true,
    };
  }
  // Prefer native Sheets serial + number format (works for USER_ENTERED and RAW).
  // Formatting is per-mapping only — unrelated lead fields stay untouched.
  const formatted = formatMappedValue(raw, {
    valueFormat,
    datePattern: mapping?.datePattern || "YYYY-MM-DD",
    timezone: resolveWorkflowTimezone(context, mapping),
    preferSheetsSerial: true,
  });
  if (!formatted.present) {
    return { value: "", present: false };
  }
  if (formatted.sheetsSerial && typeof formatted.value === "number") {
    return {
      value: formatted.value,
      present: true,
      sheetsNumberFormat: formatted.sheetsNumberFormat,
      sheetsSerial: true,
      displayText: formatted.displayText,
    };
  }
  return {
    value: toSheetCell(formatted.value, { valueInputMode }),
    present: true,
    sheetsNumberFormat: formatted.sheetsNumberFormat,
  };
};

/** Absolute column → Sheets numberFormat for date-formatted mappings only. */
const collectDateNumberFormats = (mappings, headers, startColIndex = 0) => {
  const list = Array.isArray(mappings) ? mappings : [];
  const cols = Array.isArray(headers) ? headers : [];
  const out = [];
  cols.forEach((h, i) => {
    const key = normalizeHeaderKey(h);
    const mapping = list.find((m) => normalizeHeaderKey(m.header) === key);
    if (!mapping) return;
    const vf = normalizeValueFormat(mapping.valueFormat || "original");
    if (vf === "original") return;
    const pattern = patternToSheetsNumberFormat(
      normalizeDatePattern(mapping.datePattern || "YYYY-MM-DD"),
      vf === "date_time"
    );
    out.push({
      columnIndex: startColIndex + i,
      pattern,
      type: vf === "date_time" ? "DATE_TIME" : "DATE",
    });
  });
  return out;
};

const applySheetNumberFormats = async ({
  credentialId,
  workspaceId,
  spreadsheetId,
  sheet,
  startRow,
  endRow,
  formats,
  diagBase = {},
}) => {
  const list = Array.isArray(formats) ? formats.filter(Boolean) : [];
  if (!list.length || !startRow || !endRow || endRow < startRow) return null;
  const meta = await resolveSheetGridProperties({
    credentialId,
    workspaceId,
    spreadsheetId,
    sheet,
  });
  const requests = list.map((f) => ({
    repeatCell: {
      range: {
        sheetId: meta.sheetId,
        startRowIndex: startRow - 1,
        endRowIndex: endRow,
        startColumnIndex: f.columnIndex,
        endColumnIndex: f.columnIndex + 1,
      },
      cell: {
        userEnteredFormat: {
          numberFormat: {
            type: f.type || "DATE",
            pattern: f.pattern,
          },
        },
      },
      fields: "userEnteredFormat.numberFormat",
    },
  }));
  await googleApiRequest({
    credentialId,
    workspaceId,
    requiredType: "google_sheets",
    url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}:batchUpdate`,
    method: "POST",
    body: { requests },
  });
  logSheets("number_format_applied", {
    ...diagBase,
    startRow,
    endRow: endRow,
    columnsAdded: list.length,
  });
  return { sheetId: meta.sheetId, formats: list.length };
};

const resolveMappedCell = (
  payload,
  mapping,
  valueInputMode,
  context = {},
  item = null
) => {
  const source = MAPPING_SOURCES.has(mapping?.source)
    ? mapping.source
    : mapping?.path
      ? "field"
      : "blank";
  if (source === "blank") {
    return { value: "", present: false };
  }
  const treatAsText = mapping?.treatAsText === true;
  if (source === "static") {
    const raw = mapping.staticValue ?? "";
    if (normalizeValueFormat(mapping?.valueFormat || "original") !== "original") {
      return applyMappingValueFormat(raw, mapping, valueInputMode, context);
    }
    return {
      value: toSheetCell(raw, { valueInputMode, treatAsText }),
      present: true,
    };
  }
  if (source === "expression") {
    const raw = expr(mapping.expression || mapping.path || "", context, item);
    if (isAbsentFieldValue(raw)) {
      return { value: "", present: false };
    }
    if (normalizeValueFormat(mapping?.valueFormat || "original") !== "original") {
      return applyMappingValueFormat(raw, mapping, valueInputMode, context);
    }
    return {
      value: toSheetCell(raw, { valueInputMode, treatAsText }),
      present: true,
    };
  }
  const path = String(mapping.path || "").trim();
  if (!path) return { value: "", present: false };
  const raw = getPathValue(payload, path);
  if (isAbsentFieldValue(raw)) return { value: "", present: false };
  if (normalizeValueFormat(mapping?.valueFormat || "original") !== "original") {
    return applyMappingValueFormat(raw, mapping, valueInputMode, context);
  }
  return {
    value: toSheetCell(raw, { valueInputMode, treatAsText }),
    present: true,
  };
};

const resolveMappedRow = (
  payload,
  mappings,
  valueInputMode,
  context = {},
  item = null
) => {
  const row = {};
  const present = {};
  for (const mapping of mappings || []) {
    const cell = resolveMappedCell(
      payload,
      mapping,
      valueInputMode,
      context,
      item
    );
    row[mapping.header] = cell.value;
    present[mapping.header] = cell.present;
  }
  return { row, present };
};

/** @deprecated shape kept for callers expecting a flat header→value map */
const resolveMappedRowValues = (
  payload,
  mappings,
  valueInputMode,
  context,
  item
) => resolveMappedRow(payload, mappings, valueInputMode, context, item).row;

const findDuplicateHeaderKeys = (headers) => {
  const counts = new Map();
  for (const h of headers || []) {
    const key = normalizeHeaderKey(h);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n > 1)
    .map(([k]) => k);
};

const assertNoAmbiguousHeaders = (headers) => {
  const dupes = findDuplicateHeaderKeys(headers);
  if (!dupes.length) return;
  const err = new Error(
    `Ambiguous duplicate header(s) in the sheet: ${dupes
      .map((d) => `"${d}"`)
      .join(", ")}. Rename duplicate columns, then try again.`
  );
  err.code = "GOOGLE_SHEETS_HEADERS";
  throw err;
};

const missingConfiguredHeaders = (sheetHeaders, configuredHeaders) => {
  const sheetKeys = new Set(
    (sheetHeaders || []).map((h) => normalizeHeaderKey(h)).filter(Boolean)
  );
  const missing = [];
  const seen = new Set();
  for (const h of configuredHeaders || []) {
    const key = normalizeHeaderKey(h);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!sheetKeys.has(key)) missing.push(normalizeHeaderName(h));
  }
  return missing;
};

const appendMissingHeaders = async ({
  credentialId,
  workspaceId,
  spreadsheetId,
  sheet,
  existingHeaders,
  missingHeaders,
  valueInputMode,
  diagBase = {},
}) => {
  if (!missingHeaders.length) return existingHeaders;
  const startIdx = existingHeaders.length;
  const endCol = columnIndexToLetter(startIdx + missingHeaders.length - 1);
  const startCol = columnIndexToLetter(startIdx);
  const headerRange = sheet
    ? `${sheet}!${startCol}1:${endCol}1`
    : `${startCol}1:${endCol}1`;
  const cells = missingHeaders.map((h) =>
    toSheetCell(h, { valueInputMode })
  );
  await ensureSheetGridCapacity({
    credentialId,
    workspaceId,
    spreadsheetId,
    sheet,
    requiredRows: 1,
    requiredCols: startIdx + missingHeaders.length,
    diagBase,
    expectedRange: headerRange,
  });
  try {
    await googleApiRequest({
      credentialId,
      workspaceId,
      requiredType: "google_sheets",
      url: `${sheetsValuesUrl(spreadsheetId, headerRange)}?valueInputOption=${encodeURIComponent(valueInputMode)}`,
      method: "PUT",
      body: { values: [cells] },
    });
  } catch (err) {
    logSheets("write_failed", {
      ...diagBase,
      expectedRange: headerRange,
      requiredRows: 1,
      requiredCols: startIdx + missingHeaders.length,
      httpStatus: err.providerStatus || err.statusCode || null,
      googleReason: err.googleReason || null,
      googleMessage: err.googleMessage || null,
      reason: err.message || "missing_headers_write_failed",
      code: err.code || "GOOGLE_SHEETS_WRITE_FAILED",
    });
    throw err;
  }
  return [...existingHeaders, ...missingHeaders];
};

const itemsToMatrix = (
  items,
  hasHeaderRow,
  columnOrder,
  { columnMappings = [], valueInputMode = "USER_ENTERED" } = {}
) => {
  const mappings = Array.isArray(columnMappings) ? columnMappings : [];
  const rows = items
    .map((it) => itemPayload(it) || {})
    .filter((row) => row && typeof row === "object");

  if (mappings.length) {
    const headers = mappings.map((m) => m.header);
    const matrix = [];
    if (hasHeaderRow) matrix.push(headers);
    for (const payload of rows) {
      const mapped = resolveMappedRowValues(payload, mappings, valueInputMode);
      matrix.push(headers.map((h) => (mapped[h] == null ? "" : mapped[h])));
    }
    return matrix;
  }

  const keys = columnOrder?.length
    ? columnOrder
    : [...new Set(rows.flatMap((r) => Object.keys(r || {})))];
  const matrix = [];
  if (hasHeaderRow) matrix.push(keys);
  for (const row of rows) {
    matrix.push(
      keys.map((k) => toSheetCell(row[k], { valueInputMode }))
    );
  }
  return matrix;
};

const isBlankWriteItem = (it) => {
  const payload = itemPayload(it);
  if (payload == null) return true;
  if (typeof payload !== "object") return false;
  return Object.keys(payload).length === 0;
};

const writableItems = (allItems) =>
  (Array.isArray(allItems) ? allItems : []).filter((it) => !isBlankWriteItem(it));

/**
 * Serialize writes to the same spreadsheet+tab so two runs cannot both seed headers.
 * Process-local only (in-memory Map). This is NOT distributed cross-process / multi-host
 * locking — concurrent workers on different Node processes can still race.
 */
const sheetWriteLocks = new Map();

const withSheetWriteLock = async (key, fn) => {
  const prev = sheetWriteLocks.get(key) || Promise.resolve();
  let unlock = () => {};
  const held = new Promise((resolve) => {
    unlock = resolve;
  });
  sheetWriteLocks.set(key, prev.then(() => held));
  await prev;
  try {
    return await fn();
  } finally {
    unlock();
  }
};

const rowIsBlank = (row) =>
  !Array.isArray(row) ||
  row.every((cell) => String(cell == null ? "" : cell).trim() === "");

const sheetValuesAreEmpty = (values) =>
  !Array.isArray(values) || values.length === 0 || values.every(rowIsBlank);

/**
 * Headers for a write: mapped titles when configured, else incoming field names.
 * Skips internal `_` keys. Not provider-specific.
 */
const deriveWriteHeaders = (writeItems, columnMappings, columnOrder) => {
  const mappings = Array.isArray(columnMappings) ? columnMappings : [];
  if (mappings.length) {
    return mappings.map((m) => normalizeHeaderName(m.header)).filter(Boolean);
  }
  const ordered = parseList(columnOrder);
  if (ordered.length) return ordered;
  const keys = [];
  const seen = new Set();
  for (const it of Array.isArray(writeItems) ? writeItems : []) {
    const payload = itemPayload(it) || {};
    if (!payload || typeof payload !== "object") continue;
    for (const key of Object.keys(payload)) {
      if (!key || key.startsWith("_")) continue;
      const id = key.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      keys.push(key);
    }
  }
  return keys;
};

/** Heuristic: first row looks like column titles, not lead/data content. */
const rowLooksLikeHeaders = (row) => {
  const cells = (Array.isArray(row) ? row : [])
    .map((c) => String(c == null ? "" : c).trim())
    .filter(Boolean);
  if (!cells.length) return false;
  return cells.every(
    (c) =>
      c.length <= 80 &&
      !/^https?:\/\//i.test(c) &&
      !/\n/.test(c) &&
      !/looking for|need (an? |a )?(seo|agency)/i.test(c)
  );
};

const headerRowMatchesExpected = (row, expectedHeaders) => {
  const cells = (Array.isArray(row) ? row : [])
    .map((c) => normalizeHeaderName(c).toLowerCase())
    .filter(Boolean);
  if (!cells.length) return false;
  const expected = (expectedHeaders || [])
    .map((h) => normalizeHeaderName(h).toLowerCase())
    .filter(Boolean);
  if (!expected.length) {
    return rowLooksLikeHeaders(row);
  }
  const expectedSet = new Set(expected);
  return cells.some((c) => expectedSet.has(c));
};

/**
 * empty | headers | data_without_headers | no_header_mode
 */
const classifySheetHeaderState = ({
  values,
  expectedHeaders,
  hasHeaderRow,
}) => {
  if (!hasHeaderRow) {
    return { kind: "no_header_mode", headers: [] };
  }
  if (sheetValuesAreEmpty(values)) {
    return { kind: "empty", headers: [] };
  }
  const first = values[0] || [];
  if (headerRowMatchesExpected(first, expectedHeaders)) {
    // Keep positional blanks; never invent colN/Column N labels for writes.
    return {
      kind: "headers",
      headers: sanitizeSheetHeaders(first),
    };
  }
  return { kind: "data_without_headers", headers: [] };
};

const lookupMapped = (mapped, header) => {
  if (mapped[header] != null && mapped[header] !== "") return mapped[header];
  const key = normalizeHeaderKey(header);
  const alt = Object.keys(mapped).find((k) => normalizeHeaderKey(k) === key);
  if (alt != null && mapped[alt] != null && mapped[alt] !== "") {
    return mapped[alt];
  }
  return undefined;
};

const dataMatrixForHeaders = (
  writeItems,
  headers,
  columnMappings,
  valueInputMode,
  context = {},
  { overwriteEmpty = true } = {}
) => {
  const mappings = Array.isArray(columnMappings) && columnMappings.length
    ? columnMappings
    : (headers || []).map((h) => ({ header: h, path: h, source: "field" }));
  return (writeItems || []).map((it) => {
    const payload = itemPayload(it) || {};
    const { row: mapped, present } = resolveMappedRow(
      payload,
      mappings,
      valueInputMode,
      context,
      it
    );
    return headers.map((h) => {
      if (!h || isSyntheticHeaderLabel(h)) return "";
      const key = normalizeHeaderKey(h);
      const mapping = mappings.find((m) => normalizeHeaderKey(m.header) === key);
      const presentFlag =
        present[h] === true ||
        (mapping && present[mapping.header] === true) ||
        Object.entries(present).some(
          ([k, v]) => v && normalizeHeaderKey(k) === key
        );
      const value = lookupMapped(mapped, h);
      if (value !== undefined) return value;
      if (!presentFlag && !overwriteEmpty) return "";
      if (mapping?.source === "blank") return "";
      return toSheetCell(getPathValue(payload, h), { valueInputMode });
    });
  });
};

const fetchSheetValues = async ({
  credentialId,
  workspaceId,
  spreadsheetId,
  range,
}) => {
  const res = await googleApiRequest({
    credentialId,
    workspaceId,
    requiredType: "google_sheets",
    url: `${sheetsValuesUrl(spreadsheetId, range)}?valueRenderOption=UNFORMATTED_VALUE`,
    method: "GET",
  });
  return Array.isArray(res.body?.values) ? res.body.values : [];
};

const writeHeaderRow = async ({
  credentialId,
  workspaceId,
  spreadsheetId,
  sheet,
  headers,
  valueInputMode,
  diagBase = {},
}) => {
  const safeHeaders = headers
    .filter((h) => h && !isSyntheticHeaderLabel(h))
    .map((h) => toSheetCell(h, { valueInputMode }));
  const endCol = columnIndexToLetter(Math.max(safeHeaders.length, 1) - 1);
  const headerRange = sheet
    ? `${sheet}!A1:${endCol}1`
    : `A1:${endCol}1`;
  await ensureSheetGridCapacity({
    credentialId,
    workspaceId,
    spreadsheetId,
    sheet,
    requiredRows: 1,
    requiredCols: Math.max(safeHeaders.length, 1),
    diagBase,
    expectedRange: headerRange,
  });
  try {
    await googleApiRequest({
      credentialId,
      workspaceId,
      requiredType: "google_sheets",
      url: `${sheetsValuesUrl(spreadsheetId, headerRange)}?valueInputOption=${encodeURIComponent(valueInputMode)}`,
      method: "PUT",
      body: { values: [safeHeaders] },
    });
  } catch (err) {
    logSheets("write_failed", {
      ...diagBase,
      expectedRange: headerRange,
      requiredRows: 1,
      requiredCols: Math.max(safeHeaders.length, 1),
      httpStatus: err.providerStatus || err.statusCode || null,
      googleReason: err.googleReason || null,
      googleMessage: err.googleMessage || null,
      reason: err.message || "header_write_failed",
      code: err.code || "GOOGLE_SHEETS_WRITE_FAILED",
    });
    throw err;
  }
  return safeHeaders;
};

const runSheets = async (node, context, item, allItems) => {
  const data = node.data || {};
  const credentialId = requireCredential(data);
  const operation = String(data.operation || "readRows");
  const spreadsheetId = parseSpreadsheetRef(
    String(expr(data.spreadsheetId, context, item) || "").trim()
  ).spreadsheetId;
  const sheet = String(expr(data.sheetName || data.sheet, context, item) || "").trim();
  const rangePart = String(expr(data.range, context, item) || "A:Z").trim();
  const range = sheet ? `${sheet}!${rangePart}` : rangePart;
  const hasHeaderRow = data.hasHeaderRow !== false;
  const valueRenderMode = data.valueRenderMode || "FORMATTED_VALUE";
  const valueInputMode = data.valueInputMode || "USER_ENTERED";
  const autoCreateHeaders = data.autoCreateHeaders !== false;
  const addMissingColumns = data.addMissingColumns === true;
  const overwriteEmptyOnUpdate = data.overwriteEmptyOnUpdate === true;
  const configuredMappingsEarly = parseColumnMappings(data.columnMappings);
  const configuredHeadersEarly = deriveWriteHeaders(
    [],
    configuredMappingsEarly,
    data.columnOrder
  );

  if (operation === "createSpreadsheet") {
    const title = String(expr(data.title || data.spreadsheetTitle, context, item) || "Untitled");
    const firstSheetTitle =
      String(expr(data.sheetName || data.firstSheetTitle, context, item) || "").trim() ||
      "Sheet1";
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_sheets",
      url: "https://sheets.googleapis.com/v4/spreadsheets",
      method: "POST",
      body: {
        properties: { title },
        sheets: [{ properties: { title: firstSheetTitle } }],
      },
    });
    const newId = res.body?.spreadsheetId;
    let headersWritten = false;
    if (
      autoCreateHeaders &&
      configuredHeadersEarly.length &&
      newId
    ) {
      await writeHeaderRow({
        credentialId,
        workspaceId: context.workspaceId,
        spreadsheetId: newId,
        sheet: firstSheetTitle,
        headers: configuredHeadersEarly,
        valueInputMode,
      });
      headersWritten = true;
    }
    return {
      items: [
        {
          json: {
            spreadsheetId: newId,
            title,
            sheet: firstSheetTitle,
            headersWritten,
            headers: headersWritten ? configuredHeadersEarly : [],
          },
        },
      ],
      output: {
        spreadsheetId: newId,
        title,
        sheet: firstSheetTitle,
        headersWritten,
      },
      resolved: { credentialId },
    };
  }
  if (operation === "addSheet") {
    if (!spreadsheetId) throw new Error("spreadsheetId is required");
    const title = String(expr(data.sheetName || data.title, context, item) || "Sheet");
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_sheets",
      url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      method: "POST",
      body: { requests: [{ addSheet: { properties: { title } } }] },
    });
    let headersWritten = false;
    if (autoCreateHeaders && configuredHeadersEarly.length) {
      await writeHeaderRow({
        credentialId,
        workspaceId: context.workspaceId,
        spreadsheetId,
        sheet: title,
        headers: configuredHeadersEarly,
        valueInputMode,
      });
      headersWritten = true;
    }
    return {
      items: [
        {
          json: {
            spreadsheetId,
            sheet: title,
            headersWritten,
            headers: headersWritten ? configuredHeadersEarly : [],
          },
        },
      ],
      output: { spreadsheetId, sheet: title, headersWritten },
      resolved: { credentialId, replies: res.body?.replies ? true : true },
    };
  }
  if (!spreadsheetId) throw new Error("spreadsheetId is required");

  if (operation === "getSpreadsheet") {
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_sheets",
      url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`,
      method: "GET",
    });
    const sheets = (res.body?.sheets || []).map((s) => s.properties?.title).filter(Boolean);
    return {
      items: [{ json: { spreadsheetId, title: res.body?.properties?.title, sheets } }],
      output: { spreadsheetId, sheets },
      resolved: { credentialId },
    };
  }

  if (operation === "readRows") {
    const res = await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_sheets",
      url: `${sheetsValuesUrl(spreadsheetId, range)}?valueRenderOption=${encodeURIComponent(valueRenderMode)}`,
      method: "GET",
    });
    const values = (res.body?.values || []).slice(0, SHEETS_ROW_MAX);
    const items = rowsFromMatrix(values, hasHeaderRow);
    return {
      items,
      output: { spreadsheetId, range, rowCount: items.length },
      resolved: { credentialId, spreadsheetId, range, valueRenderMode },
    };
  }

  const columnMappings = parseColumnMappings(data.columnMappings);
  const writeItems = writableItems(allItems);
  const matrixOpts = {
    columnMappings,
    valueInputMode,
  };

  if (
    (operation === "appendRows" ||
      operation === "updateRows" ||
      operation === "appendOrUpdateRows") &&
    writeItems.length === 0
  ) {
    logSheets("write_summary", {
      runId: context.runId || context.currentRunId || null,
      nodeId: node.id || context.currentNodeId || null,
      operation,
      spreadsheetId,
      sheet,
      inputCount: Array.isArray(allItems) ? allItems.length : 0,
      mappedCount: 0,
      appended: 0,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      failed: 0,
      cellsUpdated: 0,
      skippedEmpty: true,
      reason: "no_writable_input_items",
    });
    return {
      items: [],
      output: {
        spreadsheetId,
        range,
        updatedRange: null,
        skippedEmpty: true,
        rowCount: 0,
        writeSummary: {
          inputCount: Array.isArray(allItems) ? allItems.length : 0,
          mappedCount: 0,
          matched: 0,
          appended: 0,
          updated: 0,
          unchanged: 0,
          skipped: 0,
          failed: 0,
          cellsUpdated: 0,
          skippedEmpty: true,
          reason: "no_writable_input_items",
        },
        message:
          "Google Sheets write skipped — 0 writable items received from upstream. A successful workflow does not mean rows were updated.",
      },
      resolved: { credentialId, valueInputMode, skippedEmpty: true },
    };
  }

  const lockKey = `${spreadsheetId}::${sheet || ""}::${rangePart}`;
  const expectedHeaders = deriveWriteHeaders(
    writeItems,
    columnMappings,
    data.columnOrder
  );
  const diagBase = {
    runId: context.runId || context.currentRunId || null,
    nodeId: node.id || context.currentNodeId || null,
    workspaceId: context.workspaceId || null,
    operation,
    spreadsheetId,
    sheet,
  };

  const prepareSheetHeaders = async ({ existingValues }) => {
    let headersWritten = false;
    let columnsAdded = [];
    let headers = expectedHeaders;
    if (!hasHeaderRow) {
      return { headers, headersWritten, columnsAdded, existingValues };
    }
    const state = classifySheetHeaderState({
      values: existingValues,
      expectedHeaders,
      hasHeaderRow,
    });
    if (state.kind === "data_without_headers") {
      // M13.2.4A: Header Row enabled authorizes create on empty sheets and safe-replace
      // of title-like row 1 only. Ambiguous data-like row 1 must not shift rows.
      if (!expectedHeaders.length) {
        const err = new Error(
          "No column headers could be derived. Configure column mapping, then run again."
        );
        err.code = "GOOGLE_SHEETS_HEADERS";
        throw err;
      }
      const firstRow = existingValues[0] || [];
      if (rowLooksLikeHeaders(firstRow)) {
        // M13.2.4B: never auto-rename/replace headers when data rows already exist —
        // that orphans columns and breaks mappings without an explicit migration.
        const hasDataBelow = existingValues.length > 1;
        const allowReplace =
          data.allowHeaderReplace === true || data.forceHeaderReplace === true;
        if (hasDataBelow && !allowReplace) {
          const err = new Error(
            "This sheet already has a header row and existing records, but those headers " +
              "do not match your configured column mapping. OpsAi will not rename or replace " +
              "headers while data is present. Align your mappings to the existing headers, " +
              "or use an empty / test sheet."
          );
          err.code = "GOOGLE_SHEETS_HEADERS";
          err.details = {
            reason: "mismatched_headers_with_data",
            rowCount: existingValues.length,
            expectedHeaders,
          };
          throw err;
        }
        // Title-only sheet (no data rows) — safe-replace header cells only.
        headers = await writeHeaderRow({
          credentialId,
          workspaceId: context.workspaceId,
          spreadsheetId,
          sheet,
          headers: expectedHeaders,
          valueInputMode,
          diagBase,
        });
        headersWritten = true;
        const nextValues = Array.isArray(existingValues)
          ? existingValues.map((row, idx) =>
              idx === 0 ? [...headers] : [...(row || [])]
            )
          : [[...headers]];
        logSheets("headers_replaced", {
          ...diagBase,
          headersCount: headers.length,
          reason: "mismatched_header_row_title_only",
        });
        return {
          headers,
          headersWritten,
          columnsAdded,
          existingValues: nextValues,
          headerAction: "replaced",
        };
      }
      // Row 1 looks like data — do NOT silently insert a header row.
      // Shifting existing rows breaks formulas, named ranges, match positions, and mappings.
      // Require an explicit empty sheet (auto-create headers) or a recognizable title row.
      const err = new Error(
        "This sheet already has data in row 1, but those cells do not look like column titles " +
          "and do not match your configured headers. OpsAi will not insert a header row above " +
          "existing data (that would shift rows and can break formulas, named ranges, and " +
          "matching). Add a header row manually in Google Sheets, or use an empty sheet with " +
          "Header Row enabled so titles can be created safely."
      );
      err.code = "GOOGLE_SHEETS_HEADERS";
      err.details = {
        reason: "data_without_headers_ambiguous",
        rowCount: existingValues.length,
        expectedHeaders,
      };
      throw err;
    }
    if (state.kind === "empty") {
      if (!autoCreateHeaders) {
        const err = new Error(
          "The selected sheet is empty. Enable “Automatically create headers if missing”, or add a header row first."
        );
        err.code = "GOOGLE_SHEETS_HEADERS";
        throw err;
      }
      if (!expectedHeaders.length) {
        const err = new Error(
          "No column headers could be derived. Configure column mapping, then run again."
        );
        err.code = "GOOGLE_SHEETS_HEADERS";
        throw err;
      }
      headers = await writeHeaderRow({
        credentialId,
        workspaceId: context.workspaceId,
        spreadsheetId,
        sheet,
        headers: expectedHeaders,
        valueInputMode,
        diagBase,
      });
      headersWritten = true;
      return {
        headers,
        headersWritten,
        columnsAdded,
        existingValues: [headers],
      };
    }
    if (state.kind === "headers") {
      headers = state.headers;
      assertNoAmbiguousHeaders(headers);
      const missing = missingConfiguredHeaders(headers, expectedHeaders);
      if (missing.length) {
        if (!addMissingColumns) {
          const err = new Error(
            `Missing column header(s) in the selected sheet: ${missing
              .map((h) => `"${h}"`)
              .join(
                ", "
              )}. Enable “Add missing columns automatically”, or add those headers manually. Existing data was not changed.`
          );
          err.code = "GOOGLE_SHEETS_HEADERS";
          err.missingHeaders = missing;
          throw err;
        }
        headers = await appendMissingHeaders({
          credentialId,
          workspaceId: context.workspaceId,
          spreadsheetId,
          sheet,
          existingHeaders: headers,
          missingHeaders: missing,
          valueInputMode,
          diagBase,
        });
        columnsAdded = missing;
        headersWritten = true;
        const nextValues = Array.isArray(existingValues)
          ? existingValues.map((row, idx) =>
              idx === 0 ? [...headers] : [...(row || [])]
            )
          : [[...headers]];
        return {
          headers,
          headersWritten,
          columnsAdded,
          existingValues: nextValues,
        };
      }
      return { headers, headersWritten, columnsAdded, existingValues };
    }
    return { headers, headersWritten, columnsAdded, existingValues };
  };

  if (operation === "appendRows") {
    return withSheetWriteLock(lockKey, async () => {
      let headersWritten = false;
      let columnsAdded = [];
      let headers = expectedHeaders;
      let existingValues = [];
      if (hasHeaderRow) {
        existingValues = await fetchSheetValues({
          credentialId,
          workspaceId: context.workspaceId,
          spreadsheetId,
          range,
        });
        const prepared = await prepareSheetHeaders({ existingValues });
        existingValues = prepared.existingValues || existingValues;
        headers = sanitizeSheetHeaders(
          Array.isArray(existingValues?.[0]) ? existingValues[0] : prepared.headers
        );
        headersWritten = prepared.headersWritten;
        columnsAdded = prepared.columnsAdded;
      } else {
        existingValues = await fetchSheetValues({
          credentialId,
          workspaceId: context.workspaceId,
          spreadsheetId,
          range,
        });
      }
      const stamped = await prepareItemsWithSheetDisplaySerials({
        writeItems,
        mappings: columnMappings,
        workspaceId: context.workspaceId,
        spreadsheetId,
        sheet,
        existingValues,
        headers,
        hasHeaderRow,
      });
      const appendWriteItems = stamped.items;
      const values = hasHeaderRow
        ? dataMatrixForHeaders(
            appendWriteItems,
            headers,
            columnMappings,
            valueInputMode,
            context,
            { overwriteEmpty: true }
          )
        : itemsToMatrix(
            appendWriteItems,
            false,
            parseList(data.columnOrder),
            matrixOpts
          );
      const tableStartCol = resolveRangeStartColIndex(rangePart);
      logSheets("append_planned", {
        runId: context.runId || context.currentRunId || null,
        nodeId: node.id || context.currentNodeId || null,
        spreadsheetId,
        sheet,
        operation: "appendRows",
        rangePart,
        tableStartCol,
        lastOccupiedRowIndex: findLastOccupiedRowIndex(existingValues),
        rowsToAppend: values.length,
        headersCount: headers.length,
        sheetDisplaySerialAllocated: stamped.allocated || 0,
      });
      const appendResult = await appendRowsAtTableEnd({
        credentialId,
        workspaceId: context.workspaceId,
        spreadsheetId,
        sheet,
        existingValues,
        values,
        startColIndex: tableStartCol,
        expectedStartColIndex: tableStartCol,
        valueInputMode,
        diagBase,
        numberFormats: collectDateNumberFormats(
          columnMappings,
          headers,
          tableStartCol
        ),
      });
      logSheets("append_completed", {
        ...diagBase,
        operation: "appendRows",
        appended: appendResult.appended,
        updatedRange: appendResult.updatedRange,
        destRange: appendResult.destRange,
        nextRow: appendResult.nextRow,
        headersCount: headers.length,
        tableStartCol,
        expanded: appendResult.capacity?.expanded === true,
        rowCount: appendResult.capacity?.rowCount ?? null,
        columnCount: appendResult.capacity?.columnCount ?? null,
      });
      return {
        items: writeItems.map((it) => ({ json: itemPayload(it) || {} })),
        output: {
          spreadsheetId,
          range,
          updatedRange: appendResult.updatedRange,
          destRange: appendResult.destRange,
          appended: writeItems.length,
          headersWritten,
          columnsAdded,
          writeMode: "explicit_put_after_last_occupied",
        },
        resolved: { credentialId, valueInputMode, headersWritten },
      };
    });
  }

  /**
   * Resolve matchColumn against sheet headers or mapping path/header
   * (canonical path e.g. sourcePostUrl → spreadsheet header "LinkedIn Post URL").
   */
  const resolveMatchColumnRef = (rawMatch, headers, mappings) => {
    const raw = String(rawMatch || "").trim();
    if (!raw) return null;
    const byHeader = headers.findIndex(
      (h) => normalizeHeaderKey(h) === normalizeHeaderKey(raw)
    );
    if (byHeader >= 0) {
      const mapping =
        mappings.find(
          (m) =>
            normalizeHeaderKey(m.header) === normalizeHeaderKey(headers[byHeader])
        ) || null;
      return {
        matchHeader: headers[byHeader],
        matchIdx: byHeader,
        matchPath:
          mapping?.source === "field"
            ? mapping.path || headers[byHeader]
            : headers[byHeader],
        matchMapping: mapping,
      };
    }
    const byPath = mappings.find(
      (m) =>
        String(m.path || "").trim() === raw ||
        normalizeHeaderKey(m.path || "") === normalizeHeaderKey(raw) ||
        normalizeHeaderKey(m.header) === normalizeHeaderKey(raw)
    );
    if (byPath) {
      const idx = headers.findIndex(
        (h) => normalizeHeaderKey(h) === normalizeHeaderKey(byPath.header)
      );
      if (idx < 0) return null;
      return {
        matchHeader: headers[idx],
        matchIdx: idx,
        matchPath:
          byPath.source === "field" ? byPath.path || byPath.header : byPath.header,
        matchMapping: byPath,
      };
    }
    return null;
  };

  if (operation === "appendOrUpdateRows" || operation === "updateRows") {
    const matchColumn = String(
      expr(data.matchColumn || data.matchingColumn, context, item) || ""
    ).trim();
    if (!matchColumn) {
      const err = new Error(
        operation === "updateRows"
          ? "matchColumn is required for Update Rows. Choose a matching column from your configured or existing headers."
          : "matchColumn is required for Append or Update. Choose a matching column from your configured or existing headers."
      );
      err.code = "GOOGLE_SHEETS_MATCH_COLUMN";
      throw err;
    }
    const startedAt = Date.now();
    const diagBase = {
      runId: context.runId || context.currentRunId || null,
      nodeId: node.id || context.currentNodeId || null,
      workspaceId: context.workspaceId || null,
      operation,
      spreadsheetId,
      sheet,
      matchColumn,
      overwriteEmptyOnUpdate,
    };
    logSheets("input_count", {
      ...diagBase,
      inputCount: writeItems.length,
    });

    return withSheetWriteLock(lockKey, async () => {
      let existingValues = await fetchSheetValues({
        credentialId,
        workspaceId: context.workspaceId,
        spreadsheetId,
        range,
      });
      logSheets("existing_headers_loaded", {
        ...diagBase,
        headersCount: existingValues[0]?.length || 0,
      });

      let headers = [];
      let dataStartRow = 1;
      let headersWritten = false;
      let columnsAdded = [];

      if (hasHeaderRow) {
        const prepared = await prepareSheetHeaders({ existingValues });
        existingValues = prepared.existingValues || existingValues;
        headers = sanitizeSheetHeaders(
          Array.isArray(existingValues?.[0]) ? existingValues[0] : prepared.headers
        );
        headersWritten = prepared.headersWritten;
        columnsAdded = prepared.columnsAdded;
        dataStartRow = 2;
      } else if (columnMappings.length) {
        headers = columnMappings.map((m) => m.header);
      } else {
        headers = expectedHeaders;
      }

      const effectiveMappings = columnMappings.length
        ? columnMappings
        : headers.map((h) => ({ header: h, path: h, source: "field" }));
      logSheets("mapping_resolved", {
        ...diagBase,
        mappedCount: effectiveMappings.length,
        headersCount: headers.length,
      });

      const matchRef = resolveMatchColumnRef(
        matchColumn,
        headers,
        effectiveMappings
      );
      if (!matchRef) {
        logSheets("write_failed", {
          ...diagBase,
          code: "GOOGLE_SHEETS_MATCH_COLUMN",
          reason: "match_column_missing",
        });
        throw new Error(
          `Matching column "${matchColumn}" was not found in the sheet header row or column mappings. Map the field or choose a header that exists on the sheet.`
        );
      }
      const matchIdx = matchRef.matchIdx;
      const matchMapping = matchRef.matchMapping;
      const matchPath =
        matchMapping?.source === "expression"
          ? null
          : matchRef.matchPath || matchColumn;
      const resolvedMatchHeader = matchRef.matchHeader;

      const existingIndexByKey = new Map();
      const duplicateMatchKeys = new Set();
      for (let i = hasHeaderRow ? 1 : 0; i < existingValues.length; i += 1) {
        const row = existingValues[i] || [];
        const key = String(row[matchIdx] ?? "").trim();
        if (!key) continue;
        if (existingIndexByKey.has(key)) {
          duplicateMatchKeys.add(key);
          continue;
        }
        existingIndexByKey.set(key, i);
      }
      // Ambiguous keys must not update the first row or append another duplicate.
      for (const key of duplicateMatchKeys) {
        existingIndexByKey.delete(key);
      }
      logSheets("matching_completed", {
        ...diagBase,
        existingMatchKeys: existingIndexByKey.size,
        duplicateMatchKeysInSheet: duplicateMatchKeys.size,
        inputCount: writeItems.length,
      });

      const resolveIncomingMatchKey = (it) => {
        const payload = itemPayload(it) || {};
        let matchRaw;
        if (matchMapping?.source === "expression") {
          matchRaw = expr(matchMapping.expression || "", context, it);
        } else if (matchMapping?.source === "static") {
          matchRaw = matchMapping.staticValue;
        } else {
          matchRaw = getPathValue(payload, matchPath || matchColumn);
        }
        return String(
          matchRaw == null ? "" : toSheetCell(matchRaw, { valueInputMode: "RAW" })
        ).trim();
      };

      const stampedBundle = await prepareItemsWithSheetDisplaySerials({
        writeItems,
        mappings: effectiveMappings,
        workspaceId: context.workspaceId,
        spreadsheetId,
        sheet,
        existingValues,
        headers,
        hasHeaderRow,
        existingIndexByKey,
        resolveMatchKey: resolveIncomingMatchKey,
      });
      const serialReadyItems = stampedBundle.items;
      if (stampedBundle.allocated || stampedBundle.preserved) {
        logSheets("sheet_display_serial", {
          ...diagBase,
          allocated: stampedBundle.allocated,
          preserved: stampedBundle.preserved,
        });
      }

      const toAppend = [];
      let updated = 0;
      let unchanged = 0;
      let skipped = 0;
      let failed = 0;
      let cellsUpdated = 0;
      let matchedIncoming = 0;
      const skipReasons = [];
      const batchMatchKeys = new Set();

      const cellEqual = (a, b) =>
        String(a == null ? "" : a).trim() === String(b == null ? "" : b).trim();

      for (const it of serialReadyItems) {
        const payload = itemPayload(it) || {};
        let matchRaw;
        if (matchMapping?.source === "expression") {
          matchRaw = expr(matchMapping.expression || "", context, it);
        } else if (matchMapping?.source === "static") {
          matchRaw = matchMapping.staticValue;
        } else {
          matchRaw = getPathValue(payload, matchPath || matchColumn);
        }
        const matchKey = String(
          matchRaw == null ? "" : toSheetCell(matchRaw, { valueInputMode: "RAW" })
        ).trim();
        const { row: mapped, present } = resolveMappedRow(
          payload,
          effectiveMappings,
          valueInputMode,
          context,
          it
        );
        const mappedHeaderSet = new Set(
          effectiveMappings.map((m) => normalizeHeaderKey(m.header))
        );
        const rowValues = headers.map((h) => {
          const key = normalizeHeaderKey(h);
          if (!mappedHeaderSet.has(key)) return "";
          const value = lookupMapped(mapped, h);
          return value == null ? "" : value;
        });

        if (!matchKey) {
          skipped += 1;
          skipReasons.push("missing_match_key");
          continue;
        }

        if (duplicateMatchKeys.has(matchKey)) {
          skipped += 1;
          skipReasons.push("ambiguous_match_key");
          continue;
        }

        if (batchMatchKeys.has(matchKey)) {
          skipped += 1;
          skipReasons.push("duplicate_match_key_in_batch");
          continue;
        }
        batchMatchKeys.add(matchKey);

        if (existingIndexByKey.has(matchKey)) {
          matchedIncoming += 1;
          const sheetRowIndex = existingIndexByKey.get(matchKey);
          const absoluteRow = sheetRowIndex + 1;
          const existingRow = existingValues[sheetRowIndex] || [];
          const merged = headers.map((h, i) => {
            const key = normalizeHeaderKey(h);
            if (!mappedHeaderSet.has(key)) {
              return existingRow[i] == null ? "" : existingRow[i];
            }
            const mapping = effectiveMappings.find(
              (m) => normalizeHeaderKey(m.header) === key
            );
            const isPresent =
              present[h] === true ||
              (mapping && present[mapping.header] === true) ||
              Object.entries(present).some(
                ([k, v]) => v && normalizeHeaderKey(k) === key
              );
            if (!isPresent && !overwriteEmptyOnUpdate) {
              return existingRow[i] == null ? "" : existingRow[i];
            }
            return rowValues[i] == null ? "" : rowValues[i];
          });

          let changedCells = 0;
          for (let i = 0; i < merged.length; i += 1) {
            if (!cellEqual(merged[i], existingRow[i])) changedCells += 1;
          }
          if (changedCells === 0) {
            unchanged += 1;
            continue;
          }

          const writeWidth = Math.max(headers.length, existingRow.length, 1);
          const endCol = columnIndexToLetter(writeWidth - 1);
          const updateRange = sheet
            ? `${sheet}!A${absoluteRow}:${endCol}${absoluteRow}`
            : `A${absoluteRow}:${endCol}${absoluteRow}`;
          try {
            logSheets("update_started", {
              ...diagBase,
              matched: 1,
              cellsUpdated: changedCells,
            });
            await ensureSheetGridCapacity({
              credentialId,
              workspaceId: context.workspaceId,
              spreadsheetId,
              sheet,
              requiredRows: absoluteRow,
              requiredCols: writeWidth,
              diagBase,
              expectedRange: updateRange,
            });
            await googleApiRequest({
              credentialId,
              workspaceId: context.workspaceId,
              requiredType: "google_sheets",
              url: `${sheetsValuesUrl(spreadsheetId, updateRange)}?valueInputOption=${encodeURIComponent(valueInputMode)}`,
              method: "PUT",
              body: { values: [merged] },
            });
            const updateFormats = collectDateNumberFormats(
              effectiveMappings,
              headers,
              0
            );
            if (updateFormats.length) {
              try {
                await applySheetNumberFormats({
                  credentialId,
                  workspaceId: context.workspaceId,
                  spreadsheetId,
                  sheet,
                  startRow: absoluteRow,
                  endRow: absoluteRow,
                  formats: updateFormats,
                  diagBase,
                });
              } catch {
                /* values already written */
              }
            }
            existingValues[sheetRowIndex] = merged;
            updated += 1;
            cellsUpdated += changedCells;
            logSheets("update_completed", {
              ...diagBase,
              updated: 1,
              cellsUpdated: changedCells,
            });
          } catch (err) {
            failed += 1;
            logSheets("write_failed", {
              ...diagBase,
              expectedRange: updateRange,
              requiredRows: absoluteRow,
              requiredCols: writeWidth,
              httpStatus: err.providerStatus || err.statusCode || null,
              googleReason: err.googleReason || null,
              googleMessage: err.googleMessage || null,
              code: err.code || "GOOGLE_SHEETS_UPDATE_FAILED",
              reason: err.message || "update_failed",
            });
            throw err;
          }
        } else if (operation === "appendOrUpdateRows") {
          toAppend.push(rowValues);
          existingIndexByKey.set(
            matchKey,
            existingValues.length + toAppend.length - 1
          );
        } else {
          // updateRows: do not append unmatched records
          skipped += 1;
          skipReasons.push("unmatched_no_append");
        }
      }

      let updatedRange = null;
      let destRange = null;
      if (toAppend.length && operation === "appendOrUpdateRows") {
        try {
          logSheets("append_started", {
            ...diagBase,
            appended: toAppend.length,
            writeMode: "explicit_put_after_last_occupied",
          });
          const tableStartCol = resolveRangeStartColIndex(rangePart);
          logSheets("append_planned", {
            ...diagBase,
            rangePart,
            tableStartCol,
            lastOccupiedRowIndex: findLastOccupiedRowIndex(existingValues),
            rowsToAppend: toAppend.length,
          });
          const appendResult = await appendRowsAtTableEnd({
            credentialId,
            workspaceId: context.workspaceId,
            spreadsheetId,
            sheet,
            existingValues,
            values: toAppend,
            startColIndex: tableStartCol,
            expectedStartColIndex: tableStartCol,
            valueInputMode,
            diagBase,
            numberFormats: collectDateNumberFormats(
              effectiveMappings,
              headers,
              tableStartCol
            ),
          });
          updatedRange = appendResult.updatedRange;
          destRange = appendResult.destRange;
          for (const row of toAppend) {
            existingValues.push(row);
            cellsUpdated += row.filter((c) =>
              String(c == null ? "" : c).trim()
            ).length;
          }
          logSheets("append_completed", {
            ...diagBase,
            appended: toAppend.length,
            updatedRange,
            destRange,
            nextRow: appendResult.nextRow,
          });
        } catch (err) {
          failed += toAppend.length;
          logSheets("write_failed", {
            ...diagBase,
            code: err.code || "GOOGLE_SHEETS_APPEND_FAILED",
            reason: err.message || "append_failed",
          });
          throw err;
        }
      }

      const writeSummary = {
        inputCount: writeItems.length,
        mappedCount: effectiveMappings.length,
        configuredHeaderCount: expectedHeaders.length,
        existingHeaderCount: headers.length,
        matched: matchedIncoming,
        appended: toAppend.length,
        updated,
        unchanged,
        skipped,
        failed,
        cellsUpdated,
        skipReasons: [...new Set(skipReasons)],
        duplicateMatchKeysInSheet: duplicateMatchKeys.size,
        headersWritten,
        columnsAdded,
        overwriteEmptyOnUpdate,
        updatedRange,
        destRange,
        writeMode: toAppend.length
          ? "explicit_put_after_last_occupied"
          : "update_only",
        durationMs: Date.now() - startedAt,
      };
      logSheets("write_summary", { ...diagBase, ...writeSummary });

      const noWrites = updated === 0 && toAppend.length === 0;
      const message = noWrites
        ? `Google Sheets: no cells changed (in=${writeItems.length} matched=${matchedIncoming} unchanged=${unchanged} skipped=${skipped}). HTTP success does not mean enrichment wrote new values.`
        : `Google Sheets: appended=${toAppend.length} updated=${updated} unchanged=${unchanged} skipped=${skipped} cellsUpdated=${cellsUpdated}.`;

      return {
        items: writeItems.map((it) => ({ json: itemPayload(it) || {} })),
        output: {
          spreadsheetId,
          range,
          updatedRange,
          appended: toAppend.length,
          updated,
          unchanged,
          skipped,
          failed,
          cellsUpdated,
          matchColumn: resolvedMatchHeader || matchColumn,
          matchColumnConfigured: matchColumn,
          dataStartRow,
          headersWritten,
          columnsAdded,
          overwriteEmptyOnUpdate,
          writeSummary: {
            ...writeSummary,
            matchColumn: resolvedMatchHeader || matchColumn,
          },
          message,
        },
        resolved: {
          credentialId,
          valueInputMode,
          matchColumn: resolvedMatchHeader || matchColumn,
          headersWritten,
          writeSummary,
        },
      };
    });
  }
  if (operation === "clearRange") {
    await googleApiRequest({
      credentialId,
      workspaceId: context.workspaceId,
      requiredType: "google_sheets",
      url: `${sheetsValuesUrl(spreadsheetId, range)}:clear`,
      method: "POST",
      body: {},
    });
    return {
      items: [{ json: { spreadsheetId, range, cleared: true } }],
      output: { spreadsheetId, range, cleared: true },
      resolved: { credentialId },
    };
  }
  throw new Error(`Unsupported Google Sheets operation: ${operation}`);
};

const wrapFanOut = (result, inputItem) => {
  const items = (result.items || []).map((it, i) => ({
    json: it.json ?? it,
    ...(it.binary ? { binary: it.binary } : {}),
    pairedItem: { item: 0, inputItemIndex: i },
  }));
  void inputItem;
  return { ...result, items };
};

const executeGoogleNode = async (node, context) => {
  const type = node.type || node.data?.nodeType;
  const itemsIn = inputItemsOf(context);
  try {
    if (type === "googleSearchConsole") {
      const first = itemsIn[0];
      return wrapFanOut(await gscQuery(node, context, first), first);
    }
    if (type === "googleAnalytics") {
      const first = itemsIn[0];
      return wrapFanOut(await ga4Report(node, context, first), first);
    }
    if (type === "googleAds") {
      const { runGoogleAdsReport } = require("./workflowGoogleAds.service");
      const first = itemsIn[0];
      return wrapFanOut(await runGoogleAdsReport(node, context, first), first);
    }
    if (type === "gmail") {
      const out = [];
      let last = null;
      for (const item of itemsIn) {
        last = await runGmail(node, context, item);
        out.push(...(last.items || []));
      }
      return { ...last, items: out };
    }
    if (type === "googleSheets") {
      const op = String(node.data?.operation || "readRows");
      if (op === "readRows" || op === "getSpreadsheet" || op === "createSpreadsheet" || op === "addSheet" || op === "clearRange") {
        return wrapFanOut(await runSheets(node, context, itemsIn[0], itemsIn), itemsIn[0]);
      }
      return runSheets(node, context, itemsIn[0], itemsIn);
    }
    throw new Error(`Unknown Google node: ${type}`);
  } catch (err) {
    if (err && err.code && String(err.code).startsWith("GOOGLE_")) throw err;
    if (err && err.providerStatus) throw err;
    throw err;
  }
};

const sanitizeGoogleSheetsNodeData = (data) => {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const next = { ...data };
  if (next.columnMappings != null) {
    next.columnMappings = parseColumnMappings(next.columnMappings);
  }
  if (next.matchColumn != null) {
    next.matchColumn = String(next.matchColumn).trim();
  }
  if (next.mappingMode != null) {
    const mode = String(next.mappingMode).trim().toLowerCase();
    next.mappingMode = mode === "automatic" ? "automatic" : "manual";
  }
  if (next.autoCreateHeaders != null) {
    next.autoCreateHeaders = next.autoCreateHeaders !== false;
  }
  if (next.addMissingColumns != null) {
    next.addMissingColumns = next.addMissingColumns === true;
  }
  if (next.overwriteEmptyOnUpdate != null) {
    next.overwriteEmptyOnUpdate = next.overwriteEmptyOnUpdate === true;
  }
  if (Array.isArray(next.columnOrder)) {
    next.columnOrder = next.columnOrder.map((h) => String(h || "").trim()).filter(Boolean);
  }
  return next;
};

const summarizeHeaderCompatibility = (existingHeaders, configuredHeaders) => {
  const existing = sanitizeSheetHeaders(existingHeaders);
  const configured = (configuredHeaders || [])
    .map((h) => normalizeHeaderName(h))
    .filter(Boolean);
  const existingKeys = existing.map((h) => normalizeHeaderKey(h));
  const configuredKeys = configured.map((h) => normalizeHeaderKey(h));
  const matched = configured.filter((h) =>
    existingKeys.includes(normalizeHeaderKey(h))
  );
  const missing = configured.filter(
    (h) => !existingKeys.includes(normalizeHeaderKey(h))
  );
  const additional = existing.filter(
    (h) => h && !configuredKeys.includes(normalizeHeaderKey(h))
  );
  const synthetic = existing.filter((h) => isSyntheticHeaderLabel(h));
  const duplicates = findDuplicateHeaderKeys(existing);
  return {
    configuredHeaderCount: configured.length,
    existingHeaderCount: existing.filter(Boolean).length,
    matchedHeaders: matched,
    missingHeaders: missing,
    additionalUnmappedHeaders: additional,
    syntheticHeaders: synthetic,
    duplicateHeaders: duplicates,
  };
};

module.exports = {
  executeGoogleNode,
  gscQuery,
  ga4Report,
  runGmail,
  runSheets,
  getBinaryPart,
  itemsToMatrix,
  toSheetCell,
  parseColumnMappings,
  getPathValue,
  columnIndexToLetter,
  letterToColumnIndex,
  parseA1Range,
  resolveRangeStartColIndex,
  findLastOccupiedRowIndex,
  sanitizeSheetHeaders,
  isSyntheticHeaderLabel,
  appendRowsAtTableEnd,
  resolveSheetGridProperties,
  ensureSheetGridCapacity,
  summarizeHeaderCompatibility,
  deriveWriteHeaders,
  classifySheetHeaderState,
  rowLooksLikeHeaders,
  withSheetWriteLock,
  resolveMappedRow,
  resolveMappedCell,
  isAbsentFieldValue,
  missingConfiguredHeaders,
  findDuplicateHeaderKeys,
  normalizeHeaderKey,
  sanitizeGoogleSheetsNodeData,
  applyMappingValueFormat,
  resolveWorkflowTimezone,
  collectDateNumberFormats,
  applySheetNumberFormats,
  GSC_ROW_MAX,
  GA4_ROW_MAX,
  GMAIL_LIST_MAX,
  GMAIL_ATTACH_MAX_BYTES,
  SHEETS_ROW_MAX,
  GA4_METRICS,
  GA4_DIMENSIONS,
  sanitizeGoogleError,
};
