/**
 * Shared multi-value keyword list parsing (M13.2.8A).
 * Separators: comma, pipe, newline (including mixed).
 */

const normalizeKey = (value) =>
  String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

/**
 * Parse additional / exclude / custom keyword fields.
 * Accepts string or array. Preserves multi-word phrases and special chars.
 */
const parseKeywordList = (raw) => {
  const parts = [];
  const pushChunk = (chunk) => {
    const text = String(chunk || "").trim().replace(/\s+/g, " ");
    if (text) parts.push(text);
  };

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (entry == null) continue;
      if (typeof entry === "string" && /[,|\n\r]/.test(entry)) {
        // Array element itself may contain separators (legacy / paste).
        String(entry)
          .split(/[,|\n\r]+/)
          .forEach(pushChunk);
      } else {
        pushChunk(entry);
      }
    }
  } else if (raw != null && raw !== "") {
    String(raw)
      .split(/[,|\n\r]+/)
      .forEach(pushChunk);
  }

  const seen = new Set();
  const out = [];
  for (const phrase of parts) {
    const key = normalizeKey(phrase);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(phrase);
  }
  return out;
};

module.exports = {
  parseKeywordList,
  normalizeKey,
};
