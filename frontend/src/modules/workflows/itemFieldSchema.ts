/**
 * Universal item-field discovery for workflow mapping UIs (M10.3.19).
 * Declared node contracts + runtime samples. No provider-specific Sheets logic.
 */

import type { WorkflowItem, WorkflowNodeType } from "./types";
import { NODE_CONTRACTS } from "./nodeContract";
import { collectIncomingFieldPaths } from "./googleSheetsColumnMapping";
import {
  LINKEDIN_LEAD_ITEM_FIELDS,
  LINKEDIN_SHEETS_COMPAT_PATHS,
} from "./linkedinLeadItemFields";

export { LINKEDIN_LEAD_ITEM_FIELDS, LINKEDIN_SHEETS_COMPAT_PATHS };

export type ItemFieldOrigin = "declared" | "runtime" | "both";

export type ItemFieldDescriptor = {
  path: string;
  label: string;
  type?: string;
  description?: string;
  optional?: boolean;
  aliases?: string[];
  group?: string;
  origin: ItemFieldOrigin;
  sampleValue?: unknown;
  available: boolean;
};

export type DeclaredItemField = Omit<
  ItemFieldDescriptor,
  "origin" | "sampleValue" | "available"
>;

const humanizePath = (path: string) => {
  const leaf = path.split(".").pop() || path;
  return leaf
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
};

const inferType = (value: unknown): string => {
  if (value == null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (typeof value === "object") return "object";
  return "string";
};

const formatSample = (value: unknown): string | undefined => {
  if (value == null) return undefined;
  if (typeof value === "string") {
    const t = value.trim();
    if (!t) return undefined;
    return t.length > 80 ? `${t.slice(0, 77)}…` : t;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    const joined = value
      .slice(0, 3)
      .map((v) => (v == null ? "" : typeof v === "object" ? "{…}" : String(v)))
      .filter(Boolean)
      .join(", ");
    return value.length > 3 ? `${joined}…` : joined;
  }
  return undefined;
};

const getPathValue = (source: unknown, path: string): unknown => {
  if (source == null || !path) return undefined;
  let cur: unknown = source;
  for (const part of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
};

export function getDeclaredItemFields(
  nodeType: WorkflowNodeType | string | null | undefined
): DeclaredItemField[] {
  if (!nodeType) return [];
  const contract = NODE_CONTRACTS[nodeType as WorkflowNodeType];
  if (contract?.itemOutputFields?.length) {
    return contract.itemOutputFields as DeclaredItemField[];
  }
  if (nodeType === "linkedinLeadDiscovery") {
    return LINKEDIN_LEAD_ITEM_FIELDS as DeclaredItemField[];
  }
  return [];
}

export function extractSampleJson(
  items?: WorkflowItem[] | null
): Record<string, unknown> | null {
  if (!Array.isArray(items) || !items.length) return null;
  const first = items[0] as { json?: unknown };
  const json = first?.json;
  if (json && typeof json === "object" && !Array.isArray(json)) {
    return json as Record<string, unknown>;
  }
  if (first && typeof first === "object" && !Array.isArray(first)) {
    return first as Record<string, unknown>;
  }
  return null;
}

export function mergeItemFields(args: {
  declared?: DeclaredItemField[];
  sample?: unknown;
  savedPaths?: string[];
}): ItemFieldDescriptor[] {
  const declared = args.declared || [];
  const sample =
    args.sample && typeof args.sample === "object"
      ? (args.sample as Record<string, unknown>)
      : null;
  const runtimePaths = sample ? collectIncomingFieldPaths(sample) : [];
  const byPath = new Map<string, ItemFieldDescriptor>();

  for (const field of declared) {
    const sampleValue = sample ? getPathValue(sample, field.path) : undefined;
    byPath.set(field.path, {
      ...field,
      origin: "declared",
      sampleValue,
      available: true,
      optional: field.optional !== false,
    });
  }

  for (const path of runtimePaths) {
    const sampleValue = sample ? getPathValue(sample, path) : undefined;
    const existing = byPath.get(path);
    if (existing) {
      byPath.set(path, {
        ...existing,
        origin: "both",
        sampleValue:
          sampleValue !== undefined ? sampleValue : existing.sampleValue,
        type: existing.type || inferType(sampleValue),
        available: true,
      });
      continue;
    }
    byPath.set(path, {
      path,
      label: humanizePath(path),
      type: inferType(sampleValue),
      origin: "runtime",
      sampleValue,
      available: true,
      optional: true,
      group: "Runtime",
      description: "Discovered from upstream execution output.",
    });
  }

  for (const saved of args.savedPaths || []) {
    const path = String(saved || "").trim();
    if (!path || byPath.has(path)) continue;
    byPath.set(path, {
      path,
      label: humanizePath(path),
      origin: "runtime",
      available: false,
      optional: true,
      group: "Saved",
      description: "Saved mapping path — not in current declared/runtime schema.",
    });
  }

  return [...byPath.values()].sort((a, b) => {
    const ga = a.group || "Other";
    const gb = b.group || "Other";
    if (ga !== gb) return ga.localeCompare(gb);
    return a.label.localeCompare(b.label);
  });
}

const compact = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

/**
 * Suggest a field for a header using labels, aliases, paths, and leaf names.
 * Never invents paths outside the provided field list.
 */
export function suggestFieldFromDescriptors(
  header: string,
  fields: ItemFieldDescriptor[]
): string | null {
  const headerText = String(header || "").trim();
  if (!headerText || !fields.length) return null;
  const headerCompact = compact(headerText);
  if (!headerCompact) return null;

  for (const field of fields) {
    if (compact(field.path) === headerCompact) return field.path;
    if (compact(field.label) === headerCompact) return field.path;
    for (const alias of field.aliases || []) {
      if (compact(alias) === headerCompact) return field.path;
    }
  }

  const leafExact = fields.find((f) => {
    const leaf = f.path.split(".").pop() || "";
    return compact(leaf) === headerCompact;
  });
  if (leafExact) return leafExact.path;

  const tokens = headerText
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return null;

  let best: { path: string; score: number } | null = null;
  for (const field of fields) {
    const hay = compact(
      [field.label, field.path, ...(field.aliases || [])].join(" ")
    );
    let score = 0;
    if (tokens.every((t) => hay.includes(t))) score += 3;
    if (tokens.some((t) => hay === t || compact(field.path.split(".").pop() || "") === t))
      score += 2;
    if (score < 3) continue;
    if (!best || score > best.score) best = { path: field.path, score };
  }
  return best?.path || null;
}

export function fieldSearchText(field: ItemFieldDescriptor): string {
  return [
    field.label,
    field.path,
    field.description || "",
    field.type || "",
    field.group || "",
    ...(field.aliases || []),
    formatSample(field.sampleValue) || "",
  ]
    .join(" ")
    .toLowerCase();
}

export function fieldSamplePreview(field: ItemFieldDescriptor): string | undefined {
  return formatSample(field.sampleValue);
}
