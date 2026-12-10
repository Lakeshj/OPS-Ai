/**
 * M13.2.14A.1 — Derive human-readable execution progress from a run payload.
 * Does not fabricate percentages when total work is unknown.
 */

import type { WorkflowRun, WorkflowRunStepProgress } from "./types";
import { isActiveRunStatus, isTerminalRunStatus } from "./executionPollCoordinator";

const ACTIVE_STEP = new Set(["running", "waiting", "queued", "pending"]);

export const activeRunStorageKey = (workflowId: string) =>
  `opsai.workflow.activeRun.${workflowId}`;

/** In-memory fallback when sessionStorage is unavailable (SSR / offline tests). */
const memoryActiveRuns = new Map<string, string>();

const storage = () => {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

export const rememberActiveRunId = (workflowId: string, runId: string) => {
  if (!workflowId || !runId) return;
  const key = activeRunStorageKey(workflowId);
  memoryActiveRuns.set(key, runId);
  const store = storage();
  if (!store) return;
  try {
    store.setItem(key, runId);
  } catch {
    /* ignore quota */
  }
};

export const readRememberedActiveRunId = (workflowId: string) => {
  if (!workflowId) return null;
  const key = activeRunStorageKey(workflowId);
  const store = storage();
  if (store) {
    try {
      const fromStore = store.getItem(key);
      if (fromStore) return fromStore;
    } catch {
      /* fall through */
    }
  }
  return memoryActiveRuns.get(key) || null;
};

export const clearRememberedActiveRunId = (workflowId: string) => {
  if (!workflowId) return;
  const key = activeRunStorageKey(workflowId);
  memoryActiveRuns.delete(key);
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    /* ignore */
  }
};

export const summarizeExecutionStatus = (run: WorkflowRun | null | undefined) => {
  if (!run) {
    return {
      label: "Idle",
      detail: "No execution selected",
      runId: null as string | null,
      stage: null as string | null,
      nodeId: null as string | null,
      nodeType: null as string | null,
      progress: null as WorkflowRunStepProgress | null,
      indeterminate: false,
    };
  }

  const steps = Array.isArray(run.steps) ? run.steps : [];
  const active =
    [...steps].reverse().find((s) => ACTIVE_STEP.has(String(s.status || ""))) ||
    null;
  const input =
    active?.input && typeof active.input === "object"
      ? (active.input as { progress?: WorkflowRunStepProgress })
      : null;
  const progress = input?.progress || null;
  const stage = progress?.stage ? String(progress.stage) : null;

  let label = String(run.status || "unknown");
  if (run.status === "queued") label = "Queued";
  else if (run.status === "running") {
    if (stage === "searching") label = "Searching";
    else if (stage === "qualifying") label = "Qualifying";
    else if (stage === "prefetch_profiles" || stage === "prefetch_companies")
      label = "Enriching";
    else if (stage === "writing" || String(active?.nodeType || "").includes("google"))
      label = "Writing to Sheets";
    else if (String(active?.nodeType || "").includes("enrich")) label = "Enriching";
    else label = "Running";
  } else if (run.status === "succeeded") label = "Completed";
  else if (run.status === "failed") label = "Failed";
  else if (run.status === "cancelled") label = "Cancelled";

  const parts: string[] = [];
  if (active?.nodeId) parts.push(`node ${active.nodeId}`);
  if (progress?.queriesPlanned != null)
    parts.push(`queries planned ${progress.queriesPlanned}`);
  if (progress?.actorRequests != null) {
    const effective =
      progress?.effectiveMaxActorRequests != null
        ? `/${progress.effectiveMaxActorRequests}`
        : "";
    const remaining =
      progress?.actorRequestsRemaining != null
        ? ` (${progress.actorRequestsRemaining} left)`
        : "";
    parts.push(`Actor requests ${progress.actorRequests}${effective}${remaining}`);
  } else if (progress?.effectiveMaxActorRequests != null) {
    parts.push(`Actor cap ${progress.effectiveMaxActorRequests}`);
  }
  if (progress?.rawPostsRetrieved != null)
    parts.push(`raw posts ${progress.rawPostsRetrieved}`);
  if (progress?.genuineLeads != null)
    parts.push(`genuine ${progress.genuineLeads}`);
  if (progress?.estimatedCostUsd != null)
    parts.push(`est. cost $${Number(progress.estimatedCostUsd).toFixed(4)} (estimated)`);
  if (progress?.stopReason) parts.push(`stop: ${progress.stopReason}`);
  if (run.error) parts.push(String(run.error).slice(0, 160));

  return {
    label,
    detail: parts.join(" · ") || (isActiveRunStatus(run.status) ? "In progress…" : ""),
    runId: run.id,
    stage,
    nodeId: active?.nodeId || null,
    nodeType: active?.nodeType || null,
    progress,
    indeterminate: isActiveRunStatus(run.status) && !isTerminalRunStatus(run.status),
  };
};
