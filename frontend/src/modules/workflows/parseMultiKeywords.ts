/**
 * Multi-value keyword parsing (M13.2.8A).
 * Separators: comma, pipe, newline — including mixed.
 */

const normalizeKey = (value: string) =>
  String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

/**
 * Parse Additional / Exclude keyword fields from string or string[].
 * Preserves multi-word phrases; dedupes case-insensitively; drops empties.
 */
export function parseMultiKeywords(raw: unknown): string[] {
  const parts: string[] = [];
  const pushChunk = (chunk: unknown) => {
    const text = String(chunk || "")
      .trim()
      .replace(/\s+/g, " ");
    if (text) parts.push(text);
  };

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (entry == null) continue;
      if (typeof entry === "string" && /[,|\n\r]/.test(entry)) {
        String(entry)
          .split(/[,|\n\r]+/)
          .forEach(pushChunk);
      } else {
        pushChunk(entry);
      }
    }
  } else if (raw != null && String(raw) !== "") {
    String(raw)
      .split(/[,|\n\r]+/)
      .forEach(pushChunk);
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const phrase of parts) {
    const key = normalizeKey(phrase);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(phrase);
  }
  return out;
}
