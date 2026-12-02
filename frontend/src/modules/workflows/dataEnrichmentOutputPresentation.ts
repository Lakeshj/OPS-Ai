/**
 * Display-only Data Enrichment Run Results (M13.2.4).
 * Must win over LinkedIn Lead Discovery presentation when enrichmentStatus/_enrichment present.
 */

import {
  DATA_ENRICHMENT_SHEETS_COMPAT_PATHS,
  DATA_ENRICHMENT_ITEM_FIELDS,
} from "./dataEnrichmentItemFields";

export type DataEnrichmentReadableBlock = {
  title: string;
  layout: "lead_list" | "lead" | "generic";
  lines: Array<{ label: string; value: string }>;
  text: string;
  listRows?: Array<{
    id: string;
    title: string;
    subtitle?: string;
    metaBits?: string[];
    permalink?: string;
  }>;
};

const LIST_PREVIEW = 50;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const str = (value: unknown) => {
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(String).filter(Boolean).join(", ");
  return String(value).trim();
};

const getPath = (obj: Record<string, unknown>, path: string): unknown => {
  const parts = String(path || "").split(".").filter(Boolean);
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
};

const LABEL_BY_PATH = new Map(
  DATA_ENRICHMENT_ITEM_FIELDS.map((f) => [f.path, f.label] as const)
);

export function isDataEnrichmentOutputJson(
  json: Record<string, unknown> | null | undefined
): boolean {
  if (!json) return false;
  if (json.enrichmentStatus != null || json._enrichment != null) return true;
  const meta = asRecord(json._meta) || asRecord(json.meta);
  if (meta && String(meta.provider || "") === "data_enrichment") return true;
  return false;
}

export function isDataEnrichmentOutputItems(
  items: Record<string, unknown>[] | null | undefined
): boolean {
  return Boolean(items?.some((row) => isDataEnrichmentOutputJson(row)));
}

function leadTitle(json: Record<string, unknown>, index: number) {
  const author = asRecord(json.author) || {};
  const name = str(author.name) || str(json["Lead Name"]);
  const status = str(json.enrichmentStatus) || "unknown";
  return name ? `${name} · ${status}` : `Lead ${index + 1} · ${status}`;
}

function fieldLines(json: Record<string, unknown>) {
  const lines: Array<{ label: string; value: string }> = [];
  for (const path of DATA_ENRICHMENT_SHEETS_COMPAT_PATHS) {
    const label = LABEL_BY_PATH.get(path) || path;
    const raw = getPath(json, path);
    const value = str(raw);
    lines.push({ label, value: value || "—" });
  }
  const status = str(json.enrichmentStatus);
  if (status) lines.push({ label: "Enrichment Status", value: status });
  const detail = asRecord(json.enrichmentDetail);
  if (detail?.reason) {
    lines.push({ label: "Enrichment Detail", value: str(detail.reason) });
  }
  const enrichment = asRecord(json._enrichment);
  if (enrichment?.provider) {
    lines.push({
      label: "Provider",
      value: str(enrichment.provider),
    });
  }
  return lines;
}

export function resolveDataEnrichmentOutputPresentation(args: {
  items: Record<string, unknown>[];
}): {
  provider: "data_enrichment";
  blocks: DataEnrichmentReadableBlock[];
  summaryText: string;
} | null {
  const items = (args.items || []).filter((row) =>
    isDataEnrichmentOutputJson(row)
  );
  if (!items.length) {
    // Still treat as enrichment if caller already decided — show all items.
    if (!args.items?.length) return null;
  }
  const rows = items.length ? items : args.items;
  const enrichedFull = rows.filter(
    (r) => String(r.enrichmentStatus || "") === "enriched"
  ).length;
  const enrichedPartial = rows.filter(
    (r) => String(r.enrichmentStatus || "") === "partial"
  ).length;
  const enriched = enrichedFull + enrichedPartial;
  const unmatched = rows.filter(
    (r) => String(r.enrichmentStatus || "") === "unmatched"
  ).length;
  const skipped = rows.filter(
    (r) => String(r.enrichmentStatus || "") === "skipped"
  ).length;
  const failed = rows.filter(
    (r) => String(r.enrichmentStatus || "") === "failed"
  ).length;

  const listRows = rows.slice(0, LIST_PREVIEW).map((json, i) => {
    const author = asRecord(json.author) || {};
    const company = asRecord(json.company) || {};
    return {
      id: str(json.sourcePostUrl) || `enrich-${i}`,
      title: leadTitle(json, i),
      subtitle: str(author.headline) || str(company.name) || undefined,
      metaBits: [
        str(json.enrichmentStatus) || "unknown",
        str(json.sourcePlatform),
      ].filter(Boolean),
      permalink: str(json.sourcePostUrl) || undefined,
    };
  });

  const blocks: DataEnrichmentReadableBlock[] = [
    {
      title: "Data Enrichment · Enriched Leads",
      layout: "lead_list",
      lines: [
        { label: "Leads", value: String(rows.length) },
        { label: "Fully enriched", value: String(enrichedFull) },
        { label: "Partially enriched", value: String(enrichedPartial) },
        { label: "Enriched", value: String(enriched) },
        { label: "Unmatched", value: String(unmatched) },
        { label: "Skipped", value: String(skipped) },
        { label: "Failed", value: String(failed) },
      ],
      text: `${rows.length} lead(s) · enriched ${enriched} (${enrichedFull} full · ${enrichedPartial} partial) · unmatched ${unmatched} · skipped ${skipped} · failed ${failed}`,
      listRows,
    },
  ];

  rows.slice(0, 50).forEach((json, i) => {
    const lines = fieldLines(json);
    blocks.push({
      title: leadTitle(json, i),
      layout: "lead",
      lines,
      text: lines.map((l) => `${l.label}: ${l.value}`).join("\n"),
    });
  });

  return {
    provider: "data_enrichment",
    blocks,
    summaryText: `Data Enrichment · ${rows.length} lead(s)`,
  };
}
