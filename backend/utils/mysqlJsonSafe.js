/**
 * MySQL JSON columns reject isolated UTF-16 surrogates that JavaScript
 * JSON.stringify will happily emit as \uD800 / \uDC00 escapes.
 *
 * Use at workflow persistence boundaries before binding JSON parameters.
 * Preserves valid BMP text, valid surrogate pairs (emoji), and structure.
 */

const REPLACEMENT = "\uFFFD";

/**
 * Lone high surrogate OR lone low surrogate (not part of a valid pair).
 * Intentionally without the `u` flag — we must match UTF-16 code units so
 * isolated surrogates remain visible (Unicode mode would treat them oddly).
 */
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Manual scan fallback if lookbehind is unavailable. */
const replaceLoneSurrogates = (value) => {
  const s = String(value);
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i] + s[i + 1];
        i += 1;
      } else {
        out += REPLACEMENT;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      out += REPLACEMENT;
      continue;
    }
    out += s[i];
  }
  return out;
};

const hasLoneSurrogate = (value) => {
  if (typeof value !== "string" || !value.length) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
};

/**
 * Replace isolated surrogates with U+FFFD. Valid emoji pairs are untouched.
 */
const sanitizeMysqlJsonString = (value) => {
  if (typeof value !== "string" || value.length === 0) return value;
  if (!hasLoneSurrogate(value)) return value;
  try {
    return value.replace(LONE_SURROGATE_RE, REPLACEMENT);
  } catch {
    return replaceLoneSurrogates(value);
  }
};

/**
 * Truncate by UTF-16 code units without splitting a valid surrogate pair.
 */
const sliceUtf16Safe = (value, maxUnits) => {
  const s = String(value ?? "");
  const max = Math.max(0, Number(maxUnits) || 0);
  if (s.length <= max) return s;
  if (max === 0) return "";
  let end = max;
  const last = s.charCodeAt(end - 1);
  // High surrogate alone at the cut → drop it.
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return s.slice(0, end);
};

/**
 * Deep-clone sanitization for nested objects/arrays. Cycles → null.
 * Does not strip emojis or non-ASCII.
 */
const sanitizeMysqlJsonValue = (value, seen = new WeakSet()) => {
  if (value == null) return value;
  if (typeof value === "string") return sanitizeMysqlJsonString(value);
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) {
    return sanitizeMysqlJsonString(value.toString("utf8"));
  }
  if (typeof value !== "object") return value;

  if (seen.has(value)) return null;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeMysqlJsonValue(entry, seen));
  }

  const out = {};
  for (const [key, nested] of Object.entries(value)) {
    const safeKey = sanitizeMysqlJsonString(String(key));
    const next = sanitizeMysqlJsonValue(nested, seen);
    if (next !== undefined) out[safeKey] = next;
  }
  return out;
};

/**
 * JSON.stringify after MySQL-safe sanitization.
 */
const stringifyMysqlJson = (value) =>
  JSON.stringify(sanitizeMysqlJsonValue(value));

/**
 * Diagnostics: field paths with lone surrogates (no private string bodies).
 */
const findMysqlJsonUnsafePaths = (value, { maxPaths = 40 } = {}) => {
  const paths = [];
  let loneSurrogateCount = 0;

  const walk = (node, path) => {
    if (paths.length >= maxPaths) return;
    if (typeof node === "string") {
      if (!hasLoneSurrogate(node)) return;
      let count = 0;
      for (let i = 0; i < node.length; i += 1) {
        const code = node.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = i + 1 < node.length ? node.charCodeAt(i + 1) : 0;
          if (next >= 0xdc00 && next <= 0xdfff) {
            i += 1;
          } else {
            count += 1;
          }
          continue;
        }
        if (code >= 0xdc00 && code <= 0xdfff) count += 1;
      }
      loneSurrogateCount += count;
      paths.push({
        path: path || "$",
        loneSurrogateCount: count,
        stringLength: node.length,
      });
      return;
    }
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${path}[${i}]`);
        if (paths.length >= maxPaths) return;
      }
      return;
    }
    for (const [key, nested] of Object.entries(node)) {
      walk(nested, path ? `${path}.${key}` : key);
      if (paths.length >= maxPaths) return;
    }
  };

  walk(value, "");
  return {
    loneSurrogateCount,
    affectedPathCount: paths.length,
    paths,
  };
};

module.exports = {
  REPLACEMENT,
  hasLoneSurrogate,
  sanitizeMysqlJsonString,
  sanitizeMysqlJsonValue,
  stringifyMysqlJson,
  sliceUtf16Safe,
  findMysqlJsonUnsafePaths,
  LONE_SURROGATE_RE,
};
