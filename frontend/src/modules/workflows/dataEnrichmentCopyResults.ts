/**
 * Human-readable Copy Results for Data Enrichment (M13.1).
 */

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

const collectItems = (value: unknown): AnyItem[] => {
  const root = asRecord(value);
  if (!root) return [];
  if (Array.isArray(root.items)) {
    return root.items
      .map((row) => asRecord((row as AnyItem)?.json) || asRecord(row))
      .filter((row): row is AnyItem => Boolean(row));
  }
  if (Array.isArray(value)) {
    return (value as unknown[])
      .map((row) => asRecord((row as AnyItem)?.json) || asRecord(row))
      .filter((row): row is AnyItem => Boolean(row));
  }
  if (root.json && typeof root.json === "object") return [root.json as AnyItem];
  if (root.enrichmentStatus != null || root._enrichment != null) return [root];
  return [];
};

const detectProvider = (value: unknown) => {
  const root = asRecord(value);
  if (!root) return null;
  const meta = asRecord(root.meta) || asRecord(root._meta);
  if (meta?.provider === "data_enrichment") return "data_enrichment";
  if (root.provider === "data_enrichment") return "data_enrichment";
  const items = collectItems(value);
  if (items.some((i) => i.enrichmentStatus != null || i._enrichment != null)) {
    return "data_enrichment";
  }
  return null;
};

export const shouldCopyDataEnrichmentHumanReadable = (value: unknown) =>
  detectProvider(value) === "data_enrichment";

export const formatDataEnrichmentHumanReadableCopy = (value: unknown) => {
  const root = asRecord(value);
  const report =
    (asRecord(root?.meta)?.report as AnyItem) ||
    (asRecord(root?.report) as AnyItem) ||
    {};
  const items = collectItems(value);
  const lines: string[] = [];
  lines.push("Data Enrichment Results");
  lines.push(
    `Input: ${report.totalInput ?? items.length} · Enriched: ${report.enriched ?? "—"} · Skipped: ${report.skipped ?? "—"} · Unmatched: ${report.unmatched ?? "—"} · Review: ${report.review ?? "—"} · Failed: ${report.failed ?? "—"}`
  );
  const before = asRecord(report.beforeCompleteness);
  const after = asRecord(report.afterCompleteness);
  if (before || after) {
    lines.push(
      `Completeness (selected fields): ${before?.percent ?? "—"}% → ${after?.percent ?? "—"}%`
    );
  }
  lines.push(
    `Provider requests: ${report.providerRequests ?? 0} · Credits consumed: ${
      report.creditsConsumed == null ? "unavailable" : report.creditsConsumed
    }`
  );
  lines.push("");
  items.slice(0, 50).forEach((item, idx) => {
    const author = asRecord(item.author) || {};
    const company = asRecord(item.company) || {};
    const contact = asRecord(item.contact) || {};
    const requirement = asRecord(item.requirement) || {};
    lines.push(
      `#${idx + 1} ${asText(author.name) || "Unknown"} [${asText(item.enrichmentStatus) || "—"}]`
    );
    if (author.headline) lines.push(`  Designation: ${asText(author.headline)}`);
    if (author.company) lines.push(`  Company: ${asText(author.company)}`);
    if (author.location) lines.push(`  Location: ${asText(author.location)}`);
    if (company.website) lines.push(`  Website: ${asText(company.website)}`);
    if (company.linkedinUrl)
      lines.push(`  Company LinkedIn: ${asText(company.linkedinUrl)}`);
    if (company.industry) lines.push(`  Industry: ${asText(company.industry)}`);
    if (contact.workEmail) lines.push(`  Work email: ${asText(contact.workEmail)}`);
    if (contact.phone) lines.push(`  Business phone: ${asText(contact.phone)}`);
    if (requirement.budget) lines.push(`  Budget: ${asText(requirement.budget)}`);
    if (item.matchedCategories)
      lines.push(`  Service: ${asText(item.matchedCategories)}`);
    if (item.sourcePostUrl) lines.push(`  Post: ${asText(item.sourcePostUrl)}`);
    lines.push("");
  });
  if (items.length > 50) lines.push(`…and ${items.length - 50} more`);
  return lines.join("\n").trim();
};
