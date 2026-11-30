import type { WorkflowItem } from "@/modules/workflows/types";
import {
  getLeadDiscoveryProvider,
  isLeadDiscoveryOutputJson,
} from "@/modules/workflows/leadDiscoveryOutputPresentation";
import {
  asPresentationJson,
  resolveOutputPresentation,
} from "@/modules/workflows/outputPresentation";

const DIVIDER = "=".repeat(72);
const SUB_DIVIDER = "-".repeat(72);

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const clean = (value: unknown): string | null => {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const text = String(value).trim();
  return text ? text : null;
};

const stringList = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => clean(entry)).filter((entry): entry is string => Boolean(entry));
};

function productTitle(provider: string | null) {
  if (provider === "x_lead_discovery") return "X Lead Discovery Results";
  return "Meta Lead Discovery Results";
}

export function resolveLeadDiscoveryCopyItems(
  value: unknown,
  workflowItems?: WorkflowItem[]
): Record<string, unknown>[] {
  const fromValue = resolveOutputPresentation(value);
  if (
    (fromValue?.provider === "meta_lead_discovery" ||
      fromValue?.provider === "x_lead_discovery") &&
    fromValue.items.length
  ) {
    return fromValue.items;
  }
  if (workflowItems?.length) {
    const jsons = workflowItems
      .map((row) => asPresentationJson(row) || asRecord(row?.json) || asRecord(row))
      .filter((row): row is Record<string, unknown> =>
        Boolean(row && isLeadDiscoveryOutputJson(row))
      );
    if (jsons.length) return jsons;
  }
  return [];
}

function formatOne(json: Record<string, unknown>, index: number): string {
  const lines: string[] = [];
  lines.push(`Opportunity ${index}`);
  lines.push(SUB_DIVIDER);
  const platform = clean(json.sourcePlatform);
  if (platform) lines.push(`Platform: ${platform}`);
  const author = asRecord(json.author);
  if (clean(author?.name)) lines.push(`Author: ${clean(author?.name)}`);
  if (clean(author?.company)) lines.push(`Company: ${clean(author?.company)}`);
  if (clean(author?.headline)) lines.push(`Headline: ${clean(author?.headline)}`);
  if (clean(json.publishedAt)) lines.push(`Published: ${clean(json.publishedAt)}`);
  const categories = stringList(json.matchedCategories);
  if (categories.length) lines.push(`Matched categories: ${categories.join(", ")}`);
  const keywords = stringList(json.matchedKeywords);
  if (keywords.length) lines.push(`Matched keywords: ${keywords.join(", ")}`);
  const engagement = asRecord(json.engagement);
  if (clean(engagement?.likes)) lines.push(`Likes: ${clean(engagement?.likes)}`);
  if (clean(engagement?.comments)) lines.push(`Comments: ${clean(engagement?.comments)}`);
  if (clean(engagement?.reposts)) lines.push(`Reposts: ${clean(engagement?.reposts)}`);
  if (clean(json.sourcePostUrl)) lines.push(`Post URL: ${clean(json.sourcePostUrl)}`);
  if (clean(author?.profileUrl)) lines.push(`Author profile: ${clean(author?.profileUrl)}`);
  const meta = asRecord(json._meta);
  const provider = clean(json.dataProvider) || clean(meta?.dataProvider);
  if (provider) lines.push(`Data provider: ${provider}`);
  const content = json.content == null ? null : String(json.content);
  if (content) {
    lines.push("");
    lines.push("Post:");
    lines.push(content);
  }
  return lines.join("\n");
}

export function formatLeadDiscoveryHumanReadableCopy(
  value: unknown,
  workflowItems?: WorkflowItem[]
): string {
  const items = resolveLeadDiscoveryCopyItems(value, workflowItems);
  const provider =
    items[0] ? getLeadDiscoveryProvider(items[0]) : null;
  const header = [
    productTitle(provider),
    `${items.length} opportunit${items.length === 1 ? "y" : "ies"}`,
  ].join("\n");
  if (!items.length) {
    return `${header}\n\nNo candidate opportunities in this execution.`;
  }
  const bodies = items.map((row, i) => formatOne(row, i + 1));
  return [header, "", DIVIDER, bodies.join(`\n${DIVIDER}\n`), DIVIDER].join("\n");
}

export function shouldCopyLeadDiscoveryHumanReadable(value: unknown): boolean {
  const p = resolveOutputPresentation(value)?.provider;
  return p === "meta_lead_discovery" || p === "x_lead_discovery";
}
