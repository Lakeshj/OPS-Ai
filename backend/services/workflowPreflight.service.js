/**
 * M13.2.4B — Static pre-execution validation for the intended run graph.
 * Blocks billable provider starts when required node config is already invalid.
 * Skips runtime-only expression values ({{...}}) that cannot be resolved yet.
 */

const AppError = require("../utils/AppError");

const isExpression = (value) =>
  typeof value === "string" && /\{\{[\s\S]*\}\}/.test(value);

const isBlank = (value) => {
  if (value == null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
};

const nodeTypeOf = (node) =>
  String(node?.type || node?.data?.nodeType || "").trim();

const nodeLabel = (node) =>
  String(node?.data?.label || nodeTypeOf(node) || node?.id || "node");

const hasConfiguredMappings = (data) => {
  const mappings = Array.isArray(data?.columnMappings) ? data.columnMappings : [];
  return mappings.some(
    (m) =>
      m &&
      String(m.header || "").trim() &&
      (String(m.path || "").trim() ||
        String(m.expression || "").trim() ||
        String(m.value || "").trim() ||
        m.source === "blank")
  );
};

/**
 * Collect reachable node ids from start types for a full run.
 * For run-to-node / single-step modes, pass `options.nodeIds` explicitly.
 */
const collectReachableNodeIds = (definition, options = {}) => {
  if (Array.isArray(options.nodeIds) && options.nodeIds.length) {
    return new Set(options.nodeIds.map(String));
  }
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const edges = Array.isArray(definition?.edges) ? definition.edges : [];
  const byId = new Map(nodes.map((n) => [String(n.id), n]));
  const START = new Set(["trigger", "schedule", "webhook", "manualTrigger", "chatTrigger"]);
  const starts = nodes.filter((n) => START.has(nodeTypeOf(n))).map((n) => String(n.id));
  const seed =
    options.targetNodeId != null
      ? [String(options.targetNodeId)]
      : starts.length
        ? starts
        : nodes.slice(0, 1).map((n) => String(n.id));

  const outgoing = new Map();
  for (const e of edges) {
    const s = String(e.source || "");
    const t = String(e.target || "");
    if (!s || !t) continue;
    if (!outgoing.has(s)) outgoing.set(s, []);
    outgoing.get(s).push(t);
  }

  // Run-to-this-node: walk ancestors via reverse edges + include target.
  if (options.targetNodeId != null && options.mode === "runToNode") {
    const incoming = new Map();
    for (const e of edges) {
      const s = String(e.source || "");
      const t = String(e.target || "");
      if (!s || !t) continue;
      if (!incoming.has(t)) incoming.set(t, []);
      incoming.get(t).push(s);
    }
    const seen = new Set();
    const stack = [String(options.targetNodeId)];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id) || !byId.has(id)) continue;
      seen.add(id);
      for (const p of incoming.get(id) || []) stack.push(p);
    }
    return seen;
  }

  const seen = new Set();
  const stack = [...seed];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    for (const n of outgoing.get(id) || []) stack.push(n);
  }
  return seen;
};

const validateGoogleSheetsNode = (node) => {
  const data = node?.data || {};
  const issues = [];
  const op = String(data.operation || "").trim();
  if (!op) issues.push("Operation is required");

  if (isBlank(data.credentialId) || isExpression(data.credentialId)) {
    if (isBlank(data.credentialId)) {
      issues.push("Google Sheets Account is required");
    }
    // Expression credential: revalidate at runtime when resolved.
  }

  if (op && op !== "createSpreadsheet") {
    if (isBlank(data.spreadsheetId)) {
      issues.push("Spreadsheet is required");
    }
  }

  if (op === "updateRows" || op === "appendOrUpdateRows") {
    const match = String(data.matchColumn || "").trim();
    if (!match) {
      issues.push(
        op === "updateRows"
          ? "Matching Column is required for Update Rows"
          : "Matching Column is required for Append or Update Rows"
      );
    }
  }

  return issues;
};

const validateDataEnrichmentNode = (node) => {
  const data = node?.data || {};
  const issues = [];
  const provider = String(data.dataProvider || data.provider || "").trim();
  const operation = String(data.operation || "enrich_lead").trim();
  if (!provider) issues.push("Enrichment provider is required");
  if (!operation) issues.push("Enrichment operation is required");

  if (provider === "apify") {
    const mode = String(data.apifyConnectionMode || "").trim().toLowerCase();
    if (mode === "inherit") {
      if (isBlank(data.apifyInheritFromNodeId)) {
        issues.push("Select a Lead Discovery node to inherit the Apify credential from");
      }
    } else if (mode === "independent" || !mode) {
      if (isBlank(data.apifyCredentialId) && isBlank(data.credentialId)) {
        // Independent without credential — may still inherit at runtime in some builds;
        // require explicit credential when mode is independent.
        if (mode === "independent") {
          issues.push("Apify credential is required for independent connection mode");
        }
      }
    }
    const billing = String(data.apifyBillingMode || "free").toLowerCase();
    if (billing !== "free" && billing !== "paid") {
      issues.push("Apify billing mode must be free or paid");
    }
  }

  if (provider === "apollo" && isBlank(data.apolloCredentialId)) {
    issues.push("Apollo credential is required");
  }
  if (provider === "hunter" && isBlank(data.hunterCredentialId)) {
    issues.push("Hunter credential is required");
  }

  return issues;
};

const validateLinkedInLeadNode = (node) => {
  const data = node?.data || {};
  const issues = [];
  if (isBlank(data.credentialId) && !isExpression(data.credentialId)) {
    // Provider may be Native; only require when Apify-ish fields imply external.
    const provider = String(data.provider || data.dataProvider || "").toLowerCase();
    if (provider.includes("apify") || data.apifyCredentialId) {
      if (isBlank(data.credentialId) && isBlank(data.apifyCredentialId)) {
        issues.push("Lead Discovery credential is required");
      }
    }
  }
  return issues;
};

const VALIDATORS = {
  googleSheets: validateGoogleSheetsNode,
  dataEnrichment: validateDataEnrichmentNode,
  linkedinLeadDiscovery: validateLinkedInLeadNode,
};

/**
 * @returns {{ ok: true } | never } throws AppError WORKFLOW_PREFLIGHT_FAILED
 */
const assertWorkflowPreflight = (definition, options = {}) => {
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const reachable = collectReachableNodeIds(definition, options);
  const problems = [];

  for (const node of nodes) {
    const id = String(node.id || "");
    if (!reachable.has(id)) continue;
    if (node?.data?.disabled) continue;
    const type = nodeTypeOf(node);
    const validate = VALIDATORS[type];
    if (!validate) continue;
    const issues = validate(node);
    for (const message of issues) {
      problems.push({
        nodeId: id,
        nodeType: type,
        nodeLabel: nodeLabel(node),
        message,
      });
    }
  }

  if (!problems.length) return { ok: true, checkedNodes: reachable.size };

  const first = problems[0];
  const err = new AppError(
    `Failed at «${first.nodeLabel}»: ${first.message}`,
    400,
    "WORKFLOW_PREFLIGHT_FAILED"
  );
  err.details = { issues: problems, mode: options.mode || "full" };
  throw err;
};

module.exports = {
  assertWorkflowPreflight,
  collectReachableNodeIds,
  validateGoogleSheetsNode,
  validateDataEnrichmentNode,
  VALIDATORS,
  isExpression,
};
