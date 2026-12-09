/**
 * M13.2.14A — Node duplication + dependency remap (offline).
 */
import assert from "node:assert/strict";
import type { Edge, Node } from "@xyflow/react";
import {
  duplicateSnapshot,
  serializeSelection,
  pasteSnapshot,
} from "../src/modules/workflows/workflowClipboard";
import type { WorkflowNodeData } from "../src/modules/workflows/types";

let passed = 0;
const check = (name: string, fn: () => void) => {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
};

const nodes: Node[] = [
  {
    id: "linkedin-1",
    type: "linkedinLeadDiscovery",
    position: { x: 0, y: 0 },
    data: {
      label: "Digital Marketing Discovery",
      categoryIds: ["digital_marketing"],
      maxResults: 100,
      qualificationMode: "qualified",
      excludedBusinessMarkets: ["PK"],
      geoMode: "india_first_global",
    } as WorkflowNodeData,
  },
  {
    id: "enrich-1",
    type: "dataEnrichment",
    position: { x: 280, y: 0 },
    data: {
      label: "Enrich DM",
      apifyInheritFromNodeId: "linkedin-1",
      apifyCredentialMode: "inherit",
    } as WorkflowNodeData,
  },
  {
    id: "result-1",
    type: "result",
    position: { x: 560, y: 0 },
    data: {
      label: "Result",
      mapFrom: "{{steps.enrich-1.output}}",
    } as WorkflowNodeData,
  },
];

const edges: Edge[] = [
  { id: "e1", source: "linkedin-1", target: "enrich-1" },
  { id: "e2", source: "enrich-1", target: "result-1" },
];

console.log("\nM13.2.14A node duplication");

check("DUP-1 single node duplicate gets new id + config", () => {
  const snap = duplicateSnapshot(nodes, edges, new Set(["linkedin-1"]));
  assert.equal(snap.nodes.length, 1);
  assert.notEqual(snap.nodes[0].id, "linkedin-1");
  const data = snap.nodes[0].data as WorkflowNodeData;
  assert.equal(data.maxResults, 100);
  assert.equal(data.qualificationMode, "qualified");
  assert.deepEqual(data.excludedBusinessMarkets, ["PK"]);
  assert.equal(data.runStatus, undefined);
  assert.equal(data.pinnedOutput, undefined);
});

check("DUP-2 multi-node remap inherit + mapFrom", () => {
  const snap = duplicateSnapshot(
    nodes,
    edges,
    new Set(["linkedin-1", "enrich-1", "result-1"])
  );
  assert.equal(snap.nodes.length, 3);
  assert.equal(snap.edges.length, 2);
  const linkedin = snap.nodes.find((n) => n.type === "linkedinLeadDiscovery")!;
  const enrich = snap.nodes.find((n) => n.type === "dataEnrichment")!;
  const result = snap.nodes.find((n) => n.type === "result")!;
  assert.notEqual(linkedin.id, "linkedin-1");
  assert.equal(
    (enrich.data as WorkflowNodeData).apifyInheritFromNodeId,
    linkedin.id
  );
  assert.ok(
    String((result.data as WorkflowNodeData).mapFrom || "").includes(enrich.id)
  );
  assert.ok(
    !String((result.data as WorkflowNodeData).mapFrom || "").includes("enrich-1")
  );
});

check("DUP-3 single enrich keeps external inherit reference + note", () => {
  const snap = duplicateSnapshot(nodes, edges, new Set(["enrich-1"]));
  const data = snap.nodes[0].data as WorkflowNodeData & {
    _dependencyNotes?: string[];
  };
  assert.equal(data.apifyInheritFromNodeId, "linkedin-1");
  assert.ok(
    Array.isArray(data._dependencyNotes) && data._dependencyNotes.length >= 1
  );
});

check("DUP-4 serializeSelection only internal edges", () => {
  const sel = serializeSelection(nodes, edges, new Set(["linkedin-1", "enrich-1"]));
  assert.equal(sel.nodes.length, 2);
  assert.equal(sel.edges.length, 1);
  const pasted = pasteSnapshot(sel, { x: 20, y: 20 });
  assert.equal(pasted.nodes.length, 2);
  assert.ok(pasted.nodes.every((n) => n.selected === true));
});

console.log(`\nM13.2.14A duplicate checks passed: ${passed}`);
