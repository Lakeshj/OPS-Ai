/**
 * Merge enrichment patches into existing lead items without wiping values.
 */

const { getPath, setPath, isEmptyValue, cloneJson } = require("./paths");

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
    if (!refresh && !isEmptyValue(existing)) {
      skipped.push({ path, reason: "preserve_existing" });
      continue;
    }
    setPath(out, path, value);
    applied.push(path);
    if (options.fieldMeta?.[path]) {
      fieldMeta[path] = {
        ...options.fieldMeta[path],
        retrievedAt: options.fieldMeta[path].retrievedAt || new Date().toISOString(),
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
