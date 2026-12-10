"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import { ArrowLeft, Maximize2, Minimize2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { WorkflowCanvas } from "@/components/workflows/WorkflowCanvas";
import { RunLineageBadge } from "@/components/workflows/RunLineageBadge";
import { workflowsApi } from "@/modules/workflows/api";
import type {
  Workflow,
  WorkflowDefinition,
  WorkflowErrorRouting,
  WorkflowRun,
  WorkflowRunLineage,
} from "@/modules/workflows/types";
import { subworkflowErrorMessage } from "@/modules/workflows/subworkflowUx";
import { isErrorRoutingTerminal } from "@/modules/workflows/errorRoutingUx";
import {
  createExecutionPollCoordinator,
  isActiveRunStatus,
  isTerminalRunStatus,
} from "@/modules/workflows/executionPollCoordinator";
import {
  clearRememberedActiveRunId,
  readRememberedActiveRunId,
  rememberActiveRunId,
  summarizeExecutionStatus,
} from "@/modules/workflows/executionStatusSummary";

type Props = {
  focusMode?: boolean;
  onFocusModeChange?: (focus: boolean) => void;
};

export default function WorkflowEditorPage({
  focusMode = false,
  onFocusModeChange,
}: Props) {
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();
  const workflowId = String(params.workflowId || "");
  const runIdParam = searchParams.get("runId");
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [latestRun, setLatestRun] = useState<WorkflowRun | null>(null);
  const [lineage, setLineage] = useState<WorkflowRunLineage | null>(null);
  const [errorRouting, setErrorRouting] =
    useState<WorkflowErrorRouting | null>(null);
  const [resuming, setResuming] = useState(false);
  const executeInFlightRef = useRef(false);
  const pollAbortRef = useRef(0);
  const pollCoordinatorRef = useRef(
    createExecutionPollCoordinator<WorkflowRun>({
      getRun: async (runId) => workflowsApi.getRun(workflowId, runId),
      getLineage: async (runId) => workflowsApi.getRunLineage(workflowId, runId),
      getErrorRouting: async (runId) =>
        workflowsApi.getErrorRouting(workflowId, runId),
      isErrorRoutingTerminal: (routing) =>
        isErrorRoutingTerminal(routing as WorkflowErrorRouting),
      lineageEveryNTicks: 5,
    })
  );

  // Keep coordinator closures on the current workflowId.
  useEffect(() => {
    pollCoordinatorRef.current = createExecutionPollCoordinator<WorkflowRun>({
      getRun: async (runId) => workflowsApi.getRun(workflowId, runId),
      getLineage: async (runId) => workflowsApi.getRunLineage(workflowId, runId),
      getErrorRouting: async (runId) =>
        workflowsApi.getErrorRouting(workflowId, runId),
      isErrorRoutingTerminal: (routing) =>
        isErrorRoutingTerminal(routing as WorkflowErrorRouting),
      lineageEveryNTicks: 5,
    });
  }, [workflowId]);

  const applyPollResult = useCallback(
    (result: {
      run: WorkflowRun | null;
      lineage: unknown | null | undefined;
      errorRouting: unknown | null | undefined;
      stale: boolean;
      skippedOverlap: boolean;
    }) => {
      if (result.stale || result.skippedOverlap) return;
      if (result.run) {
        setLatestRun(result.run);
        if (isTerminalRunStatus(result.run.status)) {
          clearRememberedActiveRunId(workflowId);
        } else if (isActiveRunStatus(result.run.status)) {
          rememberActiveRunId(workflowId, result.run.id);
        }
      }
      if (result.lineage !== undefined) {
        setLineage((result.lineage as WorkflowRunLineage) || null);
      }
      if (result.errorRouting !== undefined) {
        const routing = result.errorRouting as WorkflowErrorRouting | null;
        setErrorRouting(
          !routing || routing.role === "none" ? null : routing
        );
      }
    },
    [workflowId]
  );

  const refreshLineage = useCallback(
    async (run: WorkflowRun | null) => {
      if (!workflowId || !run?.id) {
        setLineage(null);
        return;
      }
      try {
        const lin = await workflowsApi.getRunLineage(workflowId, run.id);
        setLineage(lin);
      } catch {
        setLineage(null);
      }
    },
    [workflowId]
  );

  const refreshErrorRouting = useCallback(
    async (run: WorkflowRun | null) => {
      if (!workflowId || !run?.id) {
        setErrorRouting(null);
        return;
      }
      try {
        const routing = await workflowsApi.getErrorRouting(workflowId, run.id);
        setErrorRouting(routing.role === "none" ? null : routing);
      } catch {
        setErrorRouting(null);
      }
    },
    [workflowId]
  );

  const syncRunIdInUrl = useCallback(
    (runId: string) => {
      const params = new URLSearchParams(searchParams.toString());
      if (params.get("runId") === runId) return;
      params.set("runId", runId);
      router.replace(`/workflows/${workflowId}?${params.toString()}`);
    },
    [router, searchParams, workflowId]
  );

  const load = useCallback(async () => {
    if (!workflowId) return;
    setLoading(true);
    try {
      let wf: Workflow | null = null;
      try {
        wf = await workflowsApi.getById(workflowId);
      } catch {
        // Part 10C.1: soft-deleted live definition — historical run view only.
        if (!runIdParam) {
          throw new Error("Workflow not found");
        }
        const historical = await workflowsApi.getRun(workflowId, runIdParam);
        if (!historical.workflowDeleted || !historical.historicalDefinition) {
          throw new Error("Workflow not found");
        }
        wf = {
          id: workflowId,
          workspaceId: historical.workspaceId || "",
          name: historical.workflowName || "Deleted workflow",
          definition: historical.historicalDefinition,
          status: "archived",
          isDeleted: true,
          deletedAt: null,
          createdBy: historical.createdBy,
          createdAt: historical.createdAt,
          updatedAt: historical.createdAt,
        };
        // Prefer lineage for workspace when available after run load.
        setLatestRun(historical);
        setWorkflow(wf);
        setName(wf.name);
        await refreshLineage(historical);
        await refreshErrorRouting(historical);
        return;
      }
      setWorkflow(wf);
      setName(wf.name);
      let detailed: WorkflowRun | null = null;
      try {
        if (runIdParam) {
          try {
            detailed = await workflowsApi.getRun(workflowId, runIdParam);
          } catch {
            toast.error("Run not found — showing latest");
            const runs = await workflowsApi.listRuns(workflowId);
            if (runs[0]) {
              detailed = await workflowsApi.getRun(workflowId, runs[0].id);
              // Keep URL runId aligned with the run actually shown (avoid dual IDs).
              syncRunIdInUrl(detailed.id);
            }
          }
        } else {
          const remembered = readRememberedActiveRunId(workflowId);
          if (remembered) {
            try {
              detailed = await workflowsApi.getRun(workflowId, remembered);
              if (detailed?.id) syncRunIdInUrl(detailed.id);
            } catch {
              clearRememberedActiveRunId(workflowId);
            }
          }
          if (!detailed) {
            const runs = await workflowsApi.listRuns(workflowId);
            if (runs[0]) {
              detailed = await workflowsApi.getRun(workflowId, runs[0].id);
            }
          }
        }
      } catch (runErr) {
        // Workflow definition loaded — do not blank the editor if a fat run
        // (e.g. large GA4 fan-out) fails to hydrate.
        console.error(runErr);
        toast.error("Workflow loaded, but run history could not be loaded");
        detailed = null;
      }
      setLatestRun(detailed);
      if (detailed?.id) {
        pollCoordinatorRef.current.resetForRun(detailed.id);
      }
      await refreshLineage(detailed);
      await refreshErrorRouting(detailed);
    } catch (error) {
      console.error(error);
      toast.error("Failed to load workflow");
      setWorkflow(null);
    } finally {
      setLoading(false);
    }
  }, [workflowId, runIdParam, refreshLineage, refreshErrorRouting, syncRunIdInUrl]);

  useEffect(() => {
    load();
  }, [load]);

  // Abort in-flight poll loops when leaving the editor.
  useEffect(() => {
    return () => {
      pollAbortRef.current += 1;
      pollCoordinatorRef.current.bump();
    };
  }, []);

  const pollRun = async (runId: string) => {
    const token = ++pollAbortRef.current;
    pollCoordinatorRef.current.resetForRun(runId);
    let last: WorkflowRun | null = latestRun;
    for (let i = 0; i < 120; i++) {
      if (token !== pollAbortRef.current) return last;
      const result = await pollCoordinatorRef.current.tick(runId);
      if (token !== pollAbortRef.current || result.stale) return last;
      if (result.skippedOverlap) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      if (result.run) {
        last = result.run;
        applyPollResult(result);
      }
      const run = result.run;
      if (!run) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      if (isTerminalRunStatus(run.status)) {
        if (run.status === "failed") {
          for (let j = 0; j < 40; j++) {
            if (token !== pollAbortRef.current) return last;
            await new Promise((r) => setTimeout(r, 1500));
            const follow = await pollCoordinatorRef.current.tick(run.id);
            if (token !== pollAbortRef.current || follow.stale) return last;
            applyPollResult(follow);
            const routing = follow.errorRouting as WorkflowErrorRouting | null;
            if (routing && isErrorRoutingTerminal(routing)) break;
          }
        }
        return run;
      }
      if (run.status === "waiting" && i === 0) {
        if (run.waitingReason === "child_run") {
          toast.message("Waiting for child workflow");
        } else {
          const mode = run.wait?.resumeMode;
          toast.message(
            mode === "manual"
              ? "Waiting for manual resume"
              : mode === "external"
                ? "Waiting for external signal"
                : run.resumeAt
                  ? `Waiting until ${new Date(run.resumeAt).toLocaleString()}`
                  : "Workflow is waiting"
          );
        }
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    return last;
  };

  // Single coordinated background poll while the viewed run is active,
  // or while Error Workflow dispatch is still non-terminal.
  useEffect(() => {
    if (!workflowId || !latestRun?.id) return;
    if (running || resuming) return;
    const followError =
      Boolean(errorRouting) && !isErrorRoutingTerminal(errorRouting);
    if (!isActiveRunStatus(latestRun.status) && !followError) return;

    let cancelled = false;
    const runId = latestRun.id;
    const tick = async () => {
      if (cancelled || pollCoordinatorRef.current.isInFlight) return;
      try {
        const result = await pollCoordinatorRef.current.tick(runId);
        if (cancelled || result.stale || result.skippedOverlap) return;
        applyPollResult(result);
      } catch {
        // ignore transient poll errors
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      pollCoordinatorRef.current.bump();
    };
  }, [
    workflowId,
    latestRun?.id,
    latestRun?.status,
    errorRouting?.role,
    errorRouting?.dispatch?.status,
    errorRouting?.dispatch?.errorRunId,
    errorRouting?.errorRun?.status,
    running,
    resuming,
    applyPollResult,
    errorRouting,
  ]);

  const handleSave = async (
    definition: WorkflowDefinition,
    options?: { quiet?: boolean }
  ) => {
    if (!workflow || workflow.isDeleted) return;
    setSaving(true);
    try {
      const updated = await workflowsApi.update(workflow.id, {
        name: name.trim() || workflow.name,
        definition,
      });
      setWorkflow(updated);
      if (!options?.quiet) toast.success("Saved");
    } catch (error) {
      console.error(error);
      if (!options?.quiet) toast.error("Failed to save");
      throw error;
    } finally {
      setSaving(false);
    }
  };

  const handleResumeRun = async () => {
    if (!workflow || !latestRun) return;
    setResuming(true);
    try {
      const result = await workflowsApi.resumeRun(workflow.id, latestRun.id);
      setLatestRun(result.run);
      toast.message("Resume signalled — continuing…");
      await pollRun(latestRun.id);
    } catch (error) {
      console.error(error);
      toast.error("Failed to resume run");
    } finally {
      setResuming(false);
    }
  };

  const handleRun = async (input: Record<string, unknown>) => {
    if (!workflow || workflow.isDeleted) return;
    if (executeInFlightRef.current || running) {
      toast.message("Execution already in progress — not starting another run");
      return;
    }
    executeInFlightRef.current = true;
    setRunning(true);
    try {
      const useWebhookDelivery = Boolean(input.__opsaiWebhookRespondTest);
      const {
        source: _source,
        __opsaiWebhookRespondTest: _flag,
        ...body
      } = input;

      if (useWebhookDelivery) {
        const delivery = await workflowsApi.testWebhook(
          workflow.id,
          Object.keys(body).length ? body : { ping: true }
        );
        setLatestRun(delivery.run);
        const params = new URLSearchParams(searchParams.toString());
        params.set("runId", delivery.run.id);
        router.replace(`/workflows/${workflow.id}?${params.toString()}`);
        const hr = delivery.httpResponse;
        if (hr) {
          const preview =
            typeof hr.body === "string"
              ? hr.body.slice(0, 120)
              : JSON.stringify(hr.body).slice(0, 120);
          toast.success(`Webhook response ${hr.statusCode}: ${preview}`);
        } else if (delivery.run.status === "succeeded") {
          toast.success("Webhook run succeeded");
        } else {
          toast.error(delivery.run.error || "Webhook run failed");
        }
        return;
      }

      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `run-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      let run;
      try {
        run = await workflowsApi.startRun(workflow.id, input, {
          idempotencyKey,
        });
      } catch (startErr) {
        // Proxy may time out after accept — recover the same idempotent run.
        try {
          run = await workflowsApi.startRun(workflow.id, input, {
            idempotencyKey,
          });
        } catch {
          throw startErr;
        }
      }
      setLatestRun(run);
      rememberActiveRunId(workflow.id, run.id);
      const params = new URLSearchParams(searchParams.toString());
      params.set("runId", run.id);
      router.replace(`/workflows/${workflow.id}?${params.toString()}`);
      toast.message(`Running workflow… ${run.id.slice(0, 8)}`);
      const finalRun = await pollRun(run.id);
      if (finalRun?.status === "succeeded") {
        clearRememberedActiveRunId(workflow.id);
        toast.success("Run succeeded");
      } else if (finalRun?.status === "failed") {
        clearRememberedActiveRunId(workflow.id);
        toast.error(
          subworkflowErrorMessage(
            finalRun.error,
            finalRun.error || "Run failed"
          )
        );
      } else if (finalRun?.status === "cancelled") {
        clearRememberedActiveRunId(workflow.id);
        toast.message("Run cancelled");
      } else toast.message("Still running… check backend logs if this hangs");
    } catch (error) {
      console.error(error);
      const message =
        error instanceof Error ? error.message : "Failed to start run";
      toast.error(subworkflowErrorMessage(message, message));
    } finally {
      executeInFlightRef.current = false;
      setRunning(false);
    }
  };

  const handlePublish = async () => {
    if (!workflow || workflow.isDeleted) return;
    setSaving(true);
    try {
      const updated = await workflowsApi.update(workflow.id, {
        status: "active",
      });
      setWorkflow(updated);
      toast.success("Workflow published");
    } catch (error) {
      console.error(error);
      toast.error("Failed to publish");
      throw error;
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-6 text-sm text-muted-foreground">Loading editor...</div>
    );
  }

  if (!workflow) {
    return (
      <div className="space-y-3 p-6">
        <div>Workflow not found.</div>
        <Button asChild variant="outline">
          <Link href="/projects">Back</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-[100dvh] flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-card/60 px-3 py-2 md:px-4">
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link
            href={`/projects/${workflow.workspaceId}?mode=workflow`}
            aria-label="Back to workspace"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden />
            <span>Workspace</span>
          </Link>
        </Button>

        <RunLineageBadge lineage={lineage} className="min-w-0 flex-1" />

        <div className="ml-auto flex items-center gap-1">
          {!focusMode && (
            <SidebarTrigger
              className="h-8 w-8"
              title="Collapse / expand app sidebar"
              aria-label="Toggle app sidebar"
            />
          )}
          <Button
            type="button"
            variant={focusMode ? "secondary" : "ghost"}
            size="sm"
            className="h-8 gap-1.5"
            onClick={() => onFocusModeChange?.(!focusMode)}
            title={
              focusMode
                ? "Show app sidebar (exit full width)"
                : "Hide app sidebar for full-width canvas"
            }
          >
            {focusMode ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
            <span className="hidden sm:inline">
              {focusMode ? "Exit full width" : "Full width"}
            </span>
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 p-3 md:p-4">
        {(() => {
          const summary = summarizeExecutionStatus(latestRun);
          if (!latestRun) return null;
          const active = isActiveRunStatus(latestRun.status) || running;
          return (
            <div
              className={`mb-3 rounded-md border px-3 py-2 text-xs ${
                latestRun.status === "failed"
                  ? "border-red-500/40 bg-red-500/10 text-red-950 dark:text-red-100"
                  : active
                    ? "border-sky-500/40 bg-sky-500/10 text-sky-950 dark:text-sky-100"
                    : "border-border bg-muted/40 text-foreground"
              }`}
              data-testid="execution-status-banner"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-medium">
                <span>{summary.label}</span>
                {summary.indeterminate ? (
                  <span className="font-normal opacity-80">in progress…</span>
                ) : null}
                <span className="font-mono font-normal opacity-80">
                  run {summary.runId}
                </span>
              </div>
              {summary.detail ? (
                <div className="mt-1 font-normal opacity-90">{summary.detail}</div>
              ) : null}
              <div className="mt-1 font-normal opacity-70">
                Closing this tab does not cancel Apify work. Use Cancel on the
                run to stop the worker when supported.
              </div>
            </div>
          );
        })()}
        <WorkflowCanvas
          workflowId={workflow.id}
          workspaceId={workflow.workspaceId}
          name={name}
          onNameChange={setName}
          definition={workflow.definition}
          onSave={handleSave}
          onRun={handleRun}
          onPublish={handlePublish}
          saving={saving}
          running={running}
          latestRun={latestRun}
          onLatestRunChange={setLatestRun}
          viewRunId={runIdParam}
          errorRouting={errorRouting}
          workflowStatus={workflow.status}
          errorWorkflowId={workflow.errorWorkflowId ?? null}
          description={workflow.description ?? ""}
          onErrorWorkflowChange={(nextId) => {
            setWorkflow((prev) =>
              prev ? { ...prev, errorWorkflowId: nextId } : prev
            );
          }}
          onSaveWorkflowSettings={async ({ description, definition }) => {
            if (!workflow || workflow.isDeleted) return;
            setSaving(true);
            try {
              const updated = await workflowsApi.update(workflow.id, {
                name: name.trim() || workflow.name,
                description: description || null,
                definition,
              });
              setWorkflow(updated);
            } finally {
              setSaving(false);
            }
          }}
          onResumeRun={handleResumeRun}
          resuming={resuming}
          historicalView={Boolean(workflow.isDeleted)}
        />
      </div>
    </div>
  );
}
