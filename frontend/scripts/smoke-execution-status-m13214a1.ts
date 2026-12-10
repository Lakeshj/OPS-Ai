/**
 * M13.2.14A.1 — Execution status summary + active-run memory (offline).
 */
import assert from "node:assert/strict";
import {
  clearRememberedActiveRunId,
  readRememberedActiveRunId,
  rememberActiveRunId,
  summarizeExecutionStatus,
} from "../src/modules/workflows/executionStatusSummary";
import type { WorkflowRun } from "../src/modules/workflows/types";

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

console.log("\nM13.2.14A.1 execution visibility");

check("VIS-1 searching stage label", () => {
  const run = {
    id: "run-abc",
    status: "running",
    steps: [
      {
        id: "s1",
        runId: "run-abc",
        nodeId: "linkedin-1",
        nodeType: "linkedinLeadDiscovery",
        status: "running",
        createdAt: new Date().toISOString(),
        input: {
          progress: {
            stage: "searching",
            queriesPlanned: 40,
            actorRequests: 3,
          },
        },
      },
    ],
  } as unknown as WorkflowRun;
  const summary = summarizeExecutionStatus(run);
  assert.equal(summary.label, "Searching");
  assert.ok(summary.detail.includes("queries planned 40"));
  assert.equal(summary.indeterminate, true);
});

check("VIS-2 failed run surfaces error", () => {
  const summary = summarizeExecutionStatus({
    id: "run-fail",
    workflowId: "wf",
    createdBy: "u",
    createdAt: new Date().toISOString(),
    status: "failed",
    error: "No companies extracted. LinkedIn may have blocked every request - try residential proxies.",
    steps: [],
  } as unknown as WorkflowRun);
  assert.equal(summary.label, "Failed");
  assert.ok(/residential proxies/i.test(summary.detail));
});

check("VIS-3 session remember/clear active run", () => {
  rememberActiveRunId("wf-1", "run-99");
  assert.equal(readRememberedActiveRunId("wf-1"), "run-99");
  clearRememberedActiveRunId("wf-1");
  assert.equal(readRememberedActiveRunId("wf-1"), null);
});

console.log(`\nM13.2.14A.1 visibility checks passed: ${passed}`);
