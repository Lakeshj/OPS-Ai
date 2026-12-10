/**
 * M13.2.14A.1 — Shared Actor-request allowance for one logical discovery node
 * execution (survives engine retries; shared across primary + extended window).
 */

/** @type {Map<string, { max: number, started: number, stoppedReason: string|null }>} */
const budgets = new Map();

const budgetKey = ({ workflowRunId, nodeId } = {}) => {
  const run = String(workflowRunId || "").trim() || "_anon_";
  const node = String(nodeId || "").trim() || "_discovery_";
  return `${run}::${node}`;
};

const getOrCreateActorRequestBudget = (
  keyOrParts,
  maxActorRequests,
  { reset = false } = {}
) => {
  const key =
    typeof keyOrParts === "string" ? keyOrParts : budgetKey(keyOrParts);
  const max = Math.min(Math.max(Number(maxActorRequests) || 1, 1), 40);
  if (reset || !budgets.has(key)) {
    budgets.set(key, { max, started: 0, stoppedReason: null });
  } else {
    // Keep consumed started; allow max to tighten if reconfigured mid-flight.
    const cur = budgets.get(key);
    cur.max = Math.min(cur.max, max);
  }
  return { key, ...budgets.get(key), remaining: Math.max(0, budgets.get(key).max - budgets.get(key).started) };
};

/**
 * Reserve one newly started Actor slot. Returns false when allowance exhausted.
 * Compatible cache hits / coalesced waits must NOT call this.
 */
const consumeActorRequestSlot = (keyOrParts) => {
  const key =
    typeof keyOrParts === "string" ? keyOrParts : budgetKey(keyOrParts);
  const cur = budgets.get(key);
  if (!cur) return { ok: false, reason: "budget_missing" };
  if (cur.started >= cur.max) {
    cur.stoppedReason = "max_actor_requests_reached";
    return {
      ok: false,
      reason: "max_actor_requests_reached",
      started: cur.started,
      max: cur.max,
      remaining: 0,
    };
  }
  cur.started += 1;
  return {
    ok: true,
    started: cur.started,
    max: cur.max,
    remaining: Math.max(0, cur.max - cur.started),
  };
};

/** Refund a reserved slot when the Actor was not newly started (cache/coalesce). */
const refundActorRequestSlot = (keyOrParts) => {
  const key =
    typeof keyOrParts === "string" ? keyOrParts : budgetKey(keyOrParts);
  const cur = budgets.get(key);
  if (!cur) return { ok: false };
  cur.started = Math.max(0, cur.started - 1);
  if (cur.stoppedReason === "max_actor_requests_reached" && cur.started < cur.max) {
    cur.stoppedReason = null;
  }
  return {
    ok: true,
    started: cur.started,
    max: cur.max,
    remaining: Math.max(0, cur.max - cur.started),
  };
};

const peekActorRequestBudget = (keyOrParts) => {
  const key =
    typeof keyOrParts === "string" ? keyOrParts : budgetKey(keyOrParts);
  const cur = budgets.get(key);
  if (!cur) return null;
  return {
    key,
    max: cur.max,
    started: cur.started,
    remaining: Math.max(0, cur.max - cur.started),
    stoppedReason: cur.stoppedReason,
  };
};

const markActorRequestBudgetStopped = (keyOrParts, reason) => {
  const key =
    typeof keyOrParts === "string" ? keyOrParts : budgetKey(keyOrParts);
  const cur = budgets.get(key);
  if (cur) cur.stoppedReason = reason || cur.stoppedReason;
};

/** Clear after terminal node success (optional). Retries must NOT clear. */
const clearActorRequestBudget = (keyOrParts) => {
  const key =
    typeof keyOrParts === "string" ? keyOrParts : budgetKey(keyOrParts);
  budgets.delete(key);
};

const _resetForTests = () => budgets.clear();

module.exports = {
  budgetKey,
  getOrCreateActorRequestBudget,
  consumeActorRequestSlot,
  refundActorRequestSlot,
  peekActorRequestBudget,
  markActorRequestBudgetStopped,
  clearActorRequestBudget,
  _resetForTests,
};
