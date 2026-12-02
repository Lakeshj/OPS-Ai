/**
 * Human-readable Copy Results for Data Enrichment (M13.1 / M13.2.7).
 * Uses the same resolveOutputPresentation model as Run Results — never treat
 * a callable/result wrapper as a single lead.
 */

import type { WorkflowItem } from "@/modules/workflows/types";
import {
  DATA_ENRICHMENT_SHEETS_COMPAT_PATHS,
  DATA_ENRICHMENT_ITEM_FIELDS,
} from "@/modules/workflows/dataEnrichmentItemFields";
import {
  isDataEnrichmentOutputJson,
} from "@/modules/workflows/dataEnrichmentOutputPresentation";
import {
  asPresentationJson,
  resolveOutputPresentation,
} from "@/modules/workflows/outputPresentation";

type AnyItem = Record<string, unknown>;

const asRecord = (value: unknown): AnyItem | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as AnyItem)
    : null;

const asText = (v: unknown) => {
  if (v == null) return "";
  if (Array.isArray(v)) return v.map(String).filter(Boolean).join(", ");
  return String(v).trim();
};

const displayOrUnavailable = (v: unknown) => {
  const text = asText(v);
  return text || "—";
};

const LABEL_BY_PATH = new Map(
  DATA_ENRICHMENT_ITEM_FIELDS.map((f) => [f.path, f.label] as const)
);

const getPath = (obj: AnyItem, path: string): unknown => {
  const parts = String(path || "").split(".").filter(Boolean);
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as AnyItem)[p];
  }
  return cur;
};

const leadIdentityKey = (row: AnyItem) => {
  const author = asRecord(row.author) || {};
  return [
    asText(row.sourcePostUrl),
    asText(author.profileUrl),
    asText(author.name),
    asText(row.enrichmentStatus),
  ].join("|");
};

/**
 * Canonical enrichment lead rows for clipboard + counts.
 * Prefers shared presentation resolver; never concatenates duplicate wrappers.
 */
export function resolveDataEnrichmentCopyItems(
  value: unknown,
  workflowItems?: WorkflowItem[]
): AnyItem[] {
  const fromValue = resolveOutputPresentation(value);
  if (fromValue?.provider === "data_enrichment" && fromValue.items.length) {
    return fromValue.items;
  }

  if (workflowItems?.length) {
    const fromItems = resolveOutputPresentation(workflowItems);
    if (fromItems?.provider === "data_enrichment" && fromItems.items.length) {
      return fromItems.items;
    }
    const jsons = workflowItems
      .map(
        (row) =>
          asPresentationJson(row) || asRecord(row?.json) || asRecord(row)
      )
      .filter((row): row is AnyItem =>
        Boolean(row && isDataEnrichmentOutputJson(row))
      );
    if (jsons.length) return jsons;
  }

  return [];
}

const pickReport = (value: unknown, items: AnyItem[]): AnyItem => {
  const root = asRecord(value);
  const fromMeta = asRecord(asRecord(root?.meta)?.report);
  const fromRoot = asRecord(root?.report);
  const firstItem = Array.isArray(root?.items) ? root.items[0] : null;
  const fromPresentationMeta = asRecord(
    asRecord(asRecord(firstItem)?.json)?._enrichment
  );
  const report = { ...(fromRoot || {}), ...(fromMeta || {}) };

  const enrichedFull = items.filter(
    (i) => asText(i.enrichmentStatus) === "enriched"
  ).length;
  const enrichedPartial = items.filter(
    (i) => asText(i.enrichmentStatus) === "partial"
  ).length;
  const unmatched = items.filter(
    (i) => asText(i.enrichmentStatus) === "unmatched"
  ).length;
  const skipped = items.filter(
    (i) => asText(i.enrichmentStatus) === "skipped"
  ).length;
  const review = items.filter(
    (i) => asText(i.enrichmentStatus) === "review"
  ).length;
  const failed = items.filter(
    (i) => asText(i.enrichmentStatus) === "failed"
  ).length;

  return {
    totalInput: report.totalInput ?? items.length,
    enriched:
      report.enriched != null
        ? report.enriched
        : enrichedFull + enrichedPartial,
    enrichedFull:
      report.enrichedFull != null ? report.enrichedFull : enrichedFull,
    enrichedPartial:
      report.enrichedPartial != null
        ? report.enrichedPartial
        : enrichedPartial,
    unmatched: report.unmatched != null ? report.unmatched : unmatched,
    skipped: report.skipped != null ? report.skipped : skipped,
    review: report.review != null ? report.review : review,
    failed: report.failed != null ? report.failed : failed,
    providerRequests: report.providerRequests,
    creditsConsumed: report.creditsConsumed,
    beforeCompleteness: report.beforeCompleteness,
    afterCompleteness: report.afterCompleteness,
    _presentationHint: fromPresentationMeta,
  };
};

const formatProviderRequests = (report: AnyItem) => {
  if (report.providerRequests == null) return "unavailable";
  const n = Number(report.providerRequests);
  if (!Number.isFinite(n)) return "unavailable";
  return String(n);
};

export const shouldCopyDataEnrichmentHumanReadable = (value: unknown) => {
  if (resolveOutputPresentation(value)?.provider === "data_enrichment") {
    return true;
  }
  const root = asRecord(value);
  if (!root) return false;
  const meta = asRecord(root.meta) || asRecord(root._meta);
  if (meta?.provider === "data_enrichment") return true;
  if (root.provider === "data_enrichment") return true;
  return resolveDataEnrichmentCopyItems(value).length > 0;
};

export const formatDataEnrichmentHumanReadableCopy = (
  value: unknown,
  workflowItems?: WorkflowItem[]
) => {
  const items = resolveDataEnrichmentCopyItems(value, workflowItems);
  const report = pickReport(value, items);
  const lines: string[] = [];

  lines.push("Data Enrichment Results");
  lines.push(
    `Input: ${report.totalInput ?? items.length} · Fully enriched: ${
      report.enrichedFull ?? "—"
    } · Partially enriched: ${report.enrichedPartial ?? "—"} · Skipped: ${
      report.skipped ?? "—"
    } · Unmatched: ${report.unmatched ?? "—"} · Review: ${
      report.review ?? "—"
    } · Failed: ${report.failed ?? "—"}`
  );
  lines.push(
    `Enriched (full+partial): ${report.enriched ?? "—"} · Leads listed: ${items.length}`
  );

  const before = asRecord(report.beforeCompleteness);
  const after = asRecord(report.afterCompleteness);
  if (before || after) {
    lines.push(
      `Completeness (selected fields): ${before?.percent ?? "—"}% → ${after?.percent ?? "—"}%`
    );
  }

  lines.push(
    `Provider requests: ${formatProviderRequests(report)} · Credits consumed: ${
      report.creditsConsumed == null ? "unavailable" : report.creditsConsumed
    }`
  );
  lines.push("");

  if (!items.length) {
    lines.push("No enrichment leads in this execution.");
    return lines.join("\n").trim();
  }

  const seen = new Set<string>();
  items.slice(0, 50).forEach((item, idx) => {
    const key = leadIdentityKey(item);
    if (seen.has(key)) return;
    seen.add(key);

    const author = asRecord(item.author) || {};
    const detail = asRecord(item.enrichmentDetail) || {};
    const name = asText(author.name) || "Unknown";
    const status = asText(item.enrichmentStatus) || "—";

    lines.push(`#${idx + 1} ${name} [${status}]`);
    for (const path of DATA_ENRICHMENT_SHEETS_COMPAT_PATHS) {
      const label = LABEL_BY_PATH.get(path) || path;
      lines.push(`  ${label}: ${displayOrUnavailable(getPath(item, path))}`);
    }
    if (detail.reason) {
      lines.push(`  Enrichment Detail: ${asText(detail.reason)}`);
    }
    if (detail.externalFieldsApplied != null) {
      lines.push(
        `  External fields applied: ${asText(detail.externalFieldsApplied)}`
      );
    }
    if (Array.isArray(detail.applied) && detail.applied.length) {
      lines.push(`  Applied paths: ${detail.applied.map(String).join(", ")}`);
    }
    lines.push("");
  });

  if (items.length > 50) lines.push(`…and ${items.length - 50} more`);
  return lines.join("\n").trim();
};
