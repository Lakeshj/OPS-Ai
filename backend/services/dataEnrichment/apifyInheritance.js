/**
 * Resolve Apify credential/billing inheritance from upstream discovery nodes (M13.2.2).
 * Never copies API tokens into node data or logs.
 */

const DISCOVERY_TYPES = new Set([
  "linkedinLeadDiscovery",
  "metaLeadDiscovery",
  "xLeadDiscovery",
]);

const nodeTypeOf = (node) =>
  String(node?.type || node?.data?.nodeType || "").trim();

const isCompatibleApifyUpstream = (node) => {
  if (!node) return false;
  if (!DISCOVERY_TYPES.has(nodeTypeOf(node))) return false;
  const data = node.data || {};
  if (String(data.dataProvider || "").trim() !== "apify") return false;
  return Boolean(String(data.apifyCredentialId || "").trim());
};

/**
 * Find unambiguous compatible upstream Apify discovery node via incoming edges.
 */
const findCompatibleApifyUpstream = (graph, nodeId) => {
  if (!graph || !nodeId) return { compatible: [], unambiguous: null };
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const incoming = edges.filter((e) => e && e.target === nodeId);
  const compatible = [];
  const seen = new Set();

  const visit = (sourceId, depth) => {
    if (!sourceId || seen.has(sourceId) || depth > 6) return;
    seen.add(sourceId);
    const node = byId.get(sourceId);
    if (!node) return;
    if (isCompatibleApifyUpstream(node)) {
      compatible.push({
        nodeId: node.id,
        label: String(node.data?.label || nodeTypeOf(node)),
        nodeType: nodeTypeOf(node),
        apifyCredentialId: String(node.data.apifyCredentialId || "").trim(),
        apifyBillingMode:
          String(node.data.apifyBillingMode || "free").toLowerCase() === "paid"
            ? "paid"
            : "free",
      });
      return;
    }
    // Walk further upstream through non-discovery pass-through nodes.
    for (const e of edges.filter((edge) => edge && edge.target === sourceId)) {
      visit(e.source, depth + 1);
    }
  };

  for (const e of incoming) visit(e.source, 0);

  // Deduplicate by credential+billing
  const unique = [];
  const keys = new Set();
  for (const c of compatible) {
    const key = `${c.apifyCredentialId}|${c.apifyBillingMode}`;
    if (keys.has(key)) continue;
    keys.add(key);
    unique.push(c);
  }

  return {
    compatible: unique,
    unambiguous: unique.length === 1 ? unique[0] : null,
  };
};

/**
 * Resolve effective Apify connection for enrichment.
 */
const resolveApifyConnection = ({
  data,
  graph,
  nodeId,
} = {}) => {
  const modeRaw = String(data?.apifyConnectionMode || "").trim().toLowerCase();
  const discovery = findCompatibleApifyUpstream(graph, nodeId);
  let mode = modeRaw;
  if (!mode) {
    mode = discovery.unambiguous ? "inherit" : "independent";
  }
  if (mode === "inherit") {
    const preferredId = String(data?.apifyInheritFromNodeId || "").trim();
    let source =
      (preferredId &&
        discovery.compatible.find((c) => c.nodeId === preferredId)) ||
      discovery.unambiguous ||
      null;
    if (!source && discovery.compatible.length === 1) {
      source = discovery.compatible[0];
    }
    if (!source) {
      return {
        mode: "independent",
        inheritAvailable: discovery.compatible.length > 0,
        compatible: discovery.compatible,
        apifyCredentialId: String(data?.apifyCredentialId || "").trim() || null,
        apifyBillingMode:
          String(data?.apifyBillingMode || "free").toLowerCase() === "paid"
            ? "paid"
            : "free",
        inheritFromNodeId: null,
        reason:
          discovery.compatible.length === 0
            ? "no_compatible_upstream"
            : "ambiguous_upstream",
      };
    }
    return {
      mode: "inherit",
      inheritAvailable: true,
      compatible: discovery.compatible,
      apifyCredentialId: source.apifyCredentialId,
      apifyBillingMode: source.apifyBillingMode,
      inheritFromNodeId: source.nodeId,
      inheritFromLabel: source.label,
      inheritFromType: source.nodeType,
      reason: null,
    };
  }
  return {
    mode: "independent",
    inheritAvailable: discovery.compatible.length > 0,
    compatible: discovery.compatible,
    apifyCredentialId: String(data?.apifyCredentialId || "").trim() || null,
    apifyBillingMode:
      String(data?.apifyBillingMode || "free").toLowerCase() === "paid"
        ? "paid"
        : "free",
    inheritFromNodeId: null,
    reason: null,
  };
};

module.exports = {
  DISCOVERY_TYPES,
  isCompatibleApifyUpstream,
  findCompatibleApifyUpstream,
  resolveApifyConnection,
};
