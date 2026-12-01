import type { WorkflowNodeData, WorkflowNodeType } from "./types";
import { getSchemaParamIssues } from "./paramSchemaValidation";

/**
 * Semantic / cross-field validation beyond declarative schema rules.
 * Basic required, type, enum, and range checks live in paramSchemaValidation.ts.
 */
function getSemanticNodeIssues(
  nodeType: WorkflowNodeType | string,
  d: WorkflowNodeData
): string[] {
  const issues: string[] = [];

  switch (nodeType) {
    case "email": {
      if (!String(d.emailBody || d.body || "").trim()) {
        issues.push("Body is required");
      }
      break;
    }
    case "set": {
      const mappings = Array.isArray(d.mappings) ? d.mappings : [];
      const valid = mappings.filter(
        (m) => String(m?.key || "").trim() && String(m?.value ?? "").length > 0
      );
      if (valid.length === 0) {
        issues.push("Add at least one key → value mapping");
      }
      break;
    }
    case "schedule": {
      const rules = Array.isArray(d.scheduleRules) ? d.scheduleRules : [];
      if (rules.length === 0 && !String(d.cron || "").trim()) {
        issues.push("Add at least one schedule rule");
      }
      for (const rule of rules) {
        const interval = rule.triggerInterval || rule.field;
        if (interval === "once" && !String(rule.runAt || "").trim()) {
          issues.push("Run once needs a date and time");
        }
        if (interval === "cron" && !String(rule.cronExpression || rule.expression || "").trim()) {
          issues.push("Custom cron needs an expression");
        }
      }
      break;
    }
    case "filter": {
      if (!String(d.fieldName || "").trim() && !String(d.left || "").trim()) {
        issues.push("Pick the field to test");
      }
      break;
    }
    case "aggregate": {
      const operation = String(d.operation || "count");
      if (operation !== "count" && !String(d.fieldName || "").trim()) {
        issues.push(`"${operation}" needs a field name`);
      }
      break;
    }
    case "googleSheets": {
      const operation = String(d.operation || "").trim();
      if (
        (operation === "updateRows" || operation === "appendOrUpdateRows") &&
        !String(d.matchColumn || "").trim()
      ) {
        issues.push(
          operation === "updateRows"
            ? "Matching Column is required for Update Rows"
            : "Matching Column is required for Append or Update Rows"
        );
      }
      break;
    }
    case "dataEnrichment": {
      const provider = String(d.dataProvider || d.provider || "").trim();
      if (!provider) {
        issues.push("Enrichment provider is required");
      }
      if (provider === "apify") {
        const mode = String(d.apifyConnectionMode || "").trim().toLowerCase();
        if (mode === "inherit" && !String(d.apifyInheritFromNodeId || "").trim()) {
          issues.push("Select a Lead Discovery node to inherit the Apify credential from");
        }
        if (
          mode === "independent" &&
          !String(d.apifyCredentialId || d.credentialId || "").trim()
        ) {
          issues.push("Apify credential is required for independent connection mode");
        }
      }
      if (provider === "apollo" && !String(d.apolloCredentialId || "").trim()) {
        issues.push("Apollo credential is required");
      }
      if (provider === "hunter" && !String(d.hunterCredentialId || "").trim()) {
        issues.push("Hunter credential is required");
      }
      break;
    }
    default:
      break;
  }

  return issues;
}

/** Returns human-readable missing/invalid config messages for a node. */
export function getNodeConfigIssues(
  nodeType: WorkflowNodeType | string | null | undefined,
  data: WorkflowNodeData | null | undefined
): string[] {
  if (!nodeType) return [];
  const d = data || {};

  const schemaIssues = getSchemaParamIssues(nodeType, d);
  const semanticIssues = getSemanticNodeIssues(nodeType, d);

  // Email body: schema checks emailBody; semantic adds legacy `body` fallback without duplicating
  const filteredSchema =
    nodeType === "email"
      ? schemaIssues.filter((i) => !i.toLowerCase().includes("body"))
      : schemaIssues;

  const merged = [...filteredSchema, ...semanticIssues];
  return [...new Set(merged)];
}

export function nodeHasMissingConfig(
  nodeType: WorkflowNodeType | string | null | undefined,
  data: WorkflowNodeData | null | undefined
): boolean {
  return getNodeConfigIssues(nodeType, data).length > 0;
}
