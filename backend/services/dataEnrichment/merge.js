/**
 * Merge enrichment patches into existing lead items without wiping values.
 * M13.2.12: never overwrite verified/higher-confidence values with weaker extracts.
 */

const { getPath, setPath, isEmptyValue, cloneJson } = require("./paths");

const verificationRank = (status) => {
  const s = String(status || "").toLowerCase();
  if (s === "verified" || s === "confirmed") return 3;
  if (s === "not_applicable") return 2;
  if (s === "syntactic_only" || s === "unverified_candidate") return 1;
  return 0;
};

/**
 * @param {object} baseItem
 * @param {Record<string, any>} patch path → value
 * @param {{ refreshExisting?: boolean, fieldMeta?: Record<string, object> }} options
 */
const mergeEnrichment = (baseItem, patch, options = {}) => {
  const refresh = options.refreshExisting === true;
  const out = cloneJson(baseItem && typeof baseItem === "object" ? baseItem : {});
  const applied = [];
  const skipped = [];
  const fieldMeta = { ...(out._enrichment?.fields || {}) };

  for (const [path, value] of Object.entries(patch || {})) {
    if (isEmptyValue(value)) {
      skipped.push({ path, reason: "empty_incoming" });
      continue;
    }
    const existing = getPath(out, path);
    const incomingMeta = options.fieldMeta?.[path];
    const existingMeta = fieldMeta[path];
    if (!isEmptyValue(existing)) {
      if (refresh) {
        // explicit refresh mode may replace
      } else {
        const stronger =
          verificationRank(incomingMeta?.verificationStatus) >
          verificationRank(existingMeta?.verificationStatus);
        // Never replace verified/existing with weaker extracted values.
        if (!stronger) {
          skipped.push({ path, reason: "preserve_existing" });
          continue;
        }
      }
    }
    setPath(out, path, value);
    applied.push(path);
    if (incomingMeta) {
      fieldMeta[path] = {
        ...incomingMeta,
        retrievedAt: incomingMeta.retrievedAt || new Date().toISOString(),
      };
    }
  }

  // Never replace author.company with an object.
  if (out.author && typeof out.author.company === "object") {
    const name = out.author.company?.name;
    out.author.company = typeof name === "string" ? name : null;
  }

  out._enrichment = {
    ...(out._enrichment && typeof out._enrichment === "object" ? out._enrichment : {}),
    fields: fieldMeta,
    lastMergedAt: new Date().toISOString(),
  };

  return { item: out, applied, skipped };
};

module.exports = {
  mergeEnrichment,
};
