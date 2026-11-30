/**
 * M13.2.3 — execution poll coordinator (offline).
 */
import assert from "node:assert/strict";
import {
  createExecutionPollCoordinator,
  isActiveRunStatus,
  isTerminalRunStatus,
} from "../src/modules/workflows/executionPollCoordinator";

type Run = {
  id: string;
  status: string;
  parentRunId?: string | null;
  rootRunId?: string | null;
  waitingReason?: string | null;
};

const calls = { run: 0, lineage: 0, routing: 0 };

const coordinator = createExecutionPollCoordinator<Run>({
  getRun: async (id) => {
    calls.run += 1;
    return { id, status: "running" };
  },
  getLineage: async () => {
    calls.lineage += 1;
    return { children: [] };
  },
  getErrorRouting: async () => {
    calls.routing += 1;
    return { role: "none" };
  },
  lineageEveryNTicks: 5,
});

async function main() {
  console.log("\nM13.2.3 execution poll coordinator");

  coordinator.resetForRun("r1");
  const t1 = await coordinator.tick("r1");
  assert.equal(t1.skippedOverlap, false);
  assert.equal(t1.stale, false);
  assert.equal(calls.run, 1);
  assert.equal(calls.lineage, 1); // first tick
  assert.equal(calls.routing, 1);

  const t2 = await coordinator.tick("r1");
  assert.equal(calls.run, 2);
  assert.equal(calls.lineage, 1); // gated — status unchanged
  assert.equal(calls.routing, 1);

  // Overlap protection
  const p1 = coordinator.tick("r1");
  const p2 = coordinator.tick("r1");
  const [a, b] = await Promise.all([p1, p2]);
  assert.ok(a.skippedOverlap || b.skippedOverlap);

  // Stale after bump
  const pending = coordinator.tick("r1");
  coordinator.bump();
  const stale = await pending;
  assert.equal(stale.stale || stale.skippedOverlap, true);

  assert.equal(isActiveRunStatus("running"), true);
  assert.equal(isTerminalRunStatus("succeeded"), true);

  console.log("M13.2.3 poll coordinator PASS");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
