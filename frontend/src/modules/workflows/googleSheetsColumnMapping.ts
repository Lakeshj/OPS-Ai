/**
 * Universal Google Sheets column-mapping helpers (M10.3.18).
 * No LinkedIn / Meta / X business schema — only generic field discovery + suggest.
 */

export type SheetsMappingSource = "field" | "expression" | "static" | "blank";

export type SheetsValueFormat = "original" | "date_only" | "date_time";

export type SheetsDatePattern =
  | "DD/MM/YYYY"
  | "DD-MM-YYYY"
  | "YYYY-MM-DD"
  | "DD MMM YYYY";

export type SheetsColumnMapping = {
  header: string;
  source?: SheetsMappingSource;
  path?: string;
  expression?: string;
  staticValue?: string;
  /** Optional cell value formatting (default: original / unchanged). */
  valueFormat?: SheetsValueFormat | string;
  datePattern?: SheetsDatePattern | string;
  /** IANA timezone; empty = workflow timezone. */
  timezone?: string;
};

export const SHEETS_DATE_PATTERNS: SheetsDatePattern[] = [
  "DD/MM/YYYY",
  "DD-MM-YYYY",
  "YYYY-MM-DD",
  "DD MMM YYYY",
];

export function normalizeHeaderKey(value: unknown): string {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function parseBulkHeaders(raw: string): string[] {
  const text = String(raw || "").trim();
  if (!text) return [];
  const parts = text
    .split(/\r?\n|\t|,/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const key = normalizeHeaderKey(part);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(part.trim());
  }
  return out;
}

export function findDuplicateHeaders(headers: string[]): string[] {
  const counts = new Map<string, number>();
  for (const h of headers) {
    const key = normalizeHeaderKey(h);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n > 1)
    .map(([k]) => k);
}

/** Collect dotted paths from a sample JSON object (skips `_` keys). */
export function collectIncomingFieldPaths(
  sample: unknown,
  { maxDepth = 4 }: { maxDepth?: number } = {}
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const walk = (value: unknown, prefix: string, depth: number) => {
    if (depth > maxDepth) {
      if (prefix && !seen.has(prefix)) {
        seen.add(prefix);
        out.push(prefix);
      }
      return;
    }
    if (value == null) {
      if (prefix && !seen.has(prefix)) {
        seen.add(prefix);
        out.push(prefix);
      }
      return;
    }
    if (Array.isArray(value)) {
      if (prefix && !seen.has(prefix)) {
        seen.add(prefix);
        out.push(prefix);
      }
      if (value.length && typeof value[0] === "object" && value[0] != null) {
        walk(value[0], prefix, depth + 1);
      }
      return;
    }
    if (typeof value !== "object") {
      if (prefix && !seen.has(prefix)) {
        seen.add(prefix);
        out.push(prefix);
      }
      return;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length && prefix && !seen.has(prefix)) {
      seen.add(prefix);
      out.push(prefix);
      return;
    }
    for (const [key, nested] of entries) {
      if (!key || key.startsWith("_")) continue;
      const path = prefix ? `${prefix}.${key}` : key;
      if (
        nested != null &&
        typeof nested === "object" &&
        !Array.isArray(nested)
      ) {
        walk(nested, path, depth + 1);
      } else {
        if (!seen.has(path)) {
          seen.add(path);
          out.push(path);
        }
      }
    }
  };

  walk(sample, "", 0);
  return out;
}

const tokenize = (value: string) =>
  normalizeHeaderKey(value)
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

/**
 * Suggest a field path for a header. Returns null when no safe match exists
 * (never fabricates unrelated mappings).
 */
export function suggestFieldForHeader(
  header: string,
  availablePaths: string[]
): string | null {
  const headerKey = normalizeHeaderKey(header).replace(/[^a-z0-9]/g, "");
  if (!headerKey || !availablePaths.length) return null;

  const exact = availablePaths.find(
    (p) => normalizeHeaderKey(p).replace(/[^a-z0-9]/g, "") === headerKey
  );
  if (exact) return exact;

  const leafExact = availablePaths.find((p) => {
    const leaf = p.split(".").pop() || "";
    return normalizeHeaderKey(leaf).replace(/[^a-z0-9]/g, "") === headerKey;
  });
  if (leafExact) return leafExact;

  const tokens = tokenize(header);
  if (!tokens.length) return null;

  let best: { path: string; score: number } | null = null;
  for (const path of availablePaths) {
    const leaf = (path.split(".").pop() || path).toLowerCase();
    const leafCompact = leaf.replace(/[^a-z0-9]/g, "");
    let score = 0;
    if (tokens.every((t) => leafCompact.includes(t))) score += 3;
    if (tokens.some((t) => leafCompact === t)) score += 2;
    if (tokens.some((t) => leaf.includes(t))) score += 1;
    if (score < 3) continue;
    if (!best || score > best.score) best = { path, score };
  }
  return best?.path || null;
}

export function applyAutomaticSuggestions(
  mappings: SheetsColumnMapping[],
  availablePaths: string[]
): SheetsColumnMapping[] {
  return mappings.map((row) => {
    const header = String(row.header || "").trim();
    if (!header) return row;
    const source = row.source || (row.path ? "field" : "blank");
    if (source !== "field" && source !== "blank") return row;
    if (row.path && String(row.path).trim()) return row;
    const suggested = suggestFieldForHeader(header, availablePaths);
    if (!suggested) return { ...row, source: source === "blank" ? "blank" : "field" };
    return { ...row, source: "field", path: suggested };
  });
}

/** Prefer descriptor-aware suggestions (labels/aliases) when available. */
export function applyAutomaticSuggestionsFromFields(
  mappings: SheetsColumnMapping[],
  suggest: (header: string) => string | null
): SheetsColumnMapping[] {
  return mappings.map((row) => {
    const header = String(row.header || "").trim();
    if (!header) return row;
    const source = row.source || (row.path ? "field" : "blank");
    if (source !== "field" && source !== "blank") return row;
    if (row.path && String(row.path).trim()) return row;
    const suggested = suggest(header);
    if (!suggested) return row;
    return { ...row, source: "field", path: suggested };
  });
}

export function mappingsFromHeaders(headers: string[]): SheetsColumnMapping[] {
  return headers.map((header) => ({
    header,
    source: "blank" as const,
    path: "",
    expression: "",
    staticValue: "",
  }));
}

export type FetchedHeaderReviewRow = {
  index: number;
  columnLetter: string;
  /** Exact sheet header text (preserve as written). */
  header: string;
  trimmed: string;
  empty: boolean;
  duplicate: boolean;
  alreadyMapped: boolean;
  selected: boolean;
  suggestedPath: string | null;
  existingPath?: string;
  existingSource?: SheetsMappingSource | string;
};

/** Build review rows from a header-only Sheets fetch (M13.2.10). */
export function buildFetchedHeaderReview(args: {
  headers: Array<{ index: number; columnLetter: string; header: string }>;
  existingMappings: SheetsColumnMapping[];
  suggest: (header: string) => string | null;
}): FetchedHeaderReviewRow[] {
  const existingByKey = new Map<string, SheetsColumnMapping>();
  for (const m of args.existingMappings || []) {
    const key = normalizeHeaderKey(m.header);
    if (!key || existingByKey.has(key)) continue;
    existingByKey.set(key, m);
  }

  const counts = new Map<string, number>();
  const trimmedList = (args.headers || []).map((h) =>
    String(h.header ?? "").trim()
  );
  for (const t of trimmedList) {
    if (!t) continue;
    const key = normalizeHeaderKey(t);
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  return (args.headers || []).map((h, i) => {
    const raw = h.header == null ? "" : String(h.header);
    const trimmed = raw.trim();
    const key = normalizeHeaderKey(trimmed);
    const empty = !trimmed;
    const duplicate = Boolean(key && (counts.get(key) || 0) > 1);
    const existing = key ? existingByKey.get(key) : undefined;
    const suggested =
      !empty && !duplicate ? args.suggest(trimmed) : null;
    return {
      index: h.index,
      columnLetter: h.columnLetter,
      header: raw,
      trimmed,
      empty,
      duplicate,
      alreadyMapped: Boolean(existing),
      selected: !empty && !duplicate,
      suggestedPath: suggested,
      existingPath: existing?.path,
      existingSource: existing?.source,
    };
  });
}

/**
 * Merge selected review rows into mappings without duplicating headers or
 * overwriting existing expression/static/date config.
 */
export function applyFetchedHeaderSelections(
  existing: SheetsColumnMapping[],
  rows: FetchedHeaderReviewRow[]
): SheetsColumnMapping[] {
  const next = [...(existing || [])];
  const present = new Set(
    next.map((m) => normalizeHeaderKey(m.header)).filter(Boolean)
  );

  for (const row of rows) {
    if (!row.selected || row.empty) continue;
    if (row.duplicate) continue;
    const key = normalizeHeaderKey(row.trimmed);
    if (!key || present.has(key)) continue;
    present.add(key);
    next.push({
      header: row.trimmed,
      source: row.suggestedPath ? "field" : "blank",
      path: row.suggestedPath || "",
      expression: "",
      staticValue: "",
      valueFormat: "original",
      datePattern: "YYYY-MM-DD",
      timezone: "",
    });
  }
  return next;
}
