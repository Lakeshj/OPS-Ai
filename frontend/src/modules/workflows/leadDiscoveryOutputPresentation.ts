export type LeadDiscoveryProvider =
  | "meta_lead_discovery"
  | "x_lead_discovery";

export type LeadDiscoveryReadableBlock = {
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

const LIST_PREVIEW = 10;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const str = (value: unknown) => (value == null ? "" : String(value).trim());

export function getLeadDiscoveryProvider(
  json: Record<string, unknown> | null | undefined
): LeadDiscoveryProvider | null {
  const meta = asRecord(json?._meta);
  const p = String(meta?.provider || "");
  if (p === "meta_lead_discovery" || p === "x_lead_discovery") {
    return p;
  }
  return null;
}

export function isLeadDiscoveryOutputJson(
  json: Record<string, unknown> | null | undefined
): boolean {
  return Boolean(getLeadDiscoveryProvider(json));
}

function productTitle(provider: LeadDiscoveryProvider) {
  return provider === "x_lead_discovery" ? "X Lead Discovery" : "Meta Lead Discovery";
}

function leadRow(json: Record<string, unknown>) {
  const content = str(json.content);
  const categories = Array.isArray(json.matchedCategories)
    ? json.matchedCategories.map(String)
    : [];
  const keywords = Array.isArray(json.matchedKeywords)
    ? json.matchedKeywords.map(String).slice(0, 3)
    : [];
  const author = asRecord(json.author);
  const engagement = asRecord(json.engagement);
  const platform = str(json.sourcePlatform);
  return {
    id: str(json.sourcePostId) || Math.random().toString(36),
    title: content.slice(0, 140) || `${platform || "Social"} post`,
    subtitle: [platform, str(json.publishedAt), author?.name ? String(author.name) : null]
      .filter(Boolean)
      .join(" · "),
    metaBits: [
      categories[0] ? `Category: ${categories[0]}` : null,
      keywords.length ? `Keywords: ${keywords.join(", ")}` : null,
      engagement?.likes != null ? `${engagement.likes} likes` : null,
      engagement?.comments != null ? `${engagement.comments} comments` : null,
      str(json.dataProvider) ? `Provider: ${str(json.dataProvider)}` : null,
    ].filter(Boolean) as string[],
    permalink: str(json.sourcePostUrl) || undefined,
  };
}

export function resolveLeadDiscoveryOutputPresentation(args: {
  items?: Record<string, unknown>[];
}): { blocks: LeadDiscoveryReadableBlock[]; summaryText: string; provider: LeadDiscoveryProvider } | null {
  const items = (args.items || []).filter((row) => isLeadDiscoveryOutputJson(row));
  if (!items.length) return null;
  const provider = getLeadDiscoveryProvider(items[0]!)!;
  const listRows = items.map(leadRow);
  const title = productTitle(provider);
  const block: LeadDiscoveryReadableBlock = {
    title,
    layout: "lead_list",
    lines: [{ label: "Count", value: String(items.length) }],
    listRows,
    text: [title, `${items.length} candidate opportunities`, "", ...listRows.map((r) => r.title)].join("\n"),
  };
  return { blocks: [block], summaryText: block.text, provider };
}

export const LEAD_DISCOVERY_LIST_PREVIEW_ROWS = LIST_PREVIEW;
