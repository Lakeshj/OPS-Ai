/**
 * M13.2.9 — stale-output dirty gate must not blank fresher production runs.
 */
import assert from "node:assert/strict";
import { resolveLatestNodeResult } from "../src/modules/workflows/occurrenceView";
import type { WorkflowRun } from "../src/modules/workflows/types";

const run: WorkflowRun = {
  id: "run-1",
  workflowId: "wf-1",
  status: "succeeded",
  startedAt: "2026-12-03T10:00:00.000Z",
  finishedAt: "2026-12-03T10:05:00.000Z",
  steps: [
    {
      id: "s1",
      nodeId: "discovery",
      status: "succeeded",
      executionIndex: 0,
      startedAt: "2026-12-03T10:01:00.000Z",
      finishedAt: "2026-12-03T10:04:00.000Z",
      output: {
        items: [{ json: { leadId: "L1", serialNo: 1 } }],
      },
    },
  ],
} as WorkflowRun;

const staleBlank = resolveLatestNodeResult({
  nodeId: "discovery",
  sessionResult: null,
  run,
  dirty: true,
  dirtyReason: "params_changed",
  dirtySince: "2026-12-03T09:00:00.000Z",
});
assert.equal(staleBlank?.cacheState, "clean");
assert.equal(staleBlank?.items?.length, 1);
assert.equal((staleBlank?.items?.[0] as { json?: { leadId?: string } })?.json?.leadId, "L1");

const trulyStale = resolveLatestNodeResult({
  nodeId: "discovery",
  sessionResult: null,
  run,
  dirty: true,
  dirtyReason: "params_changed",
  dirtySince: "2026-12-03T10:10:00.000Z",
});
assert.equal(trulyStale?.cacheState, "dirty");
assert.equal(trulyStale?.items?.length, 0);

const missingSince = resolveLatestNodeResult({
  nodeId: "discovery",
  sessionResult: null,
  run,
  dirty: true,
  dirtyReason: "params_changed",
  dirtySince: null,
});
assert.equal(missingSince?.cacheState, "clean");
assert.equal(missingSince?.items?.length, 1);

console.log("PASS smoke-occurrence-dirty-m1329");
