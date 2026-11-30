"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Clock, Play, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { WorkflowNodeType, WorkflowStatus } from "@/modules/workflows/types";
import type { WorkflowNodeData } from "@/modules/workflows/types";

type Props = {
  nodeType: WorkflowNodeType;
  data: WorkflowNodeData;
  workflowId?: string;
  workflowStatus?: WorkflowStatus;
  runInput: string;
  onRunInputChange: (value: string) => void;
  onTestTrigger?: () => void;
  onExecuteWorkflow?: () => void;
  executing?: boolean;
};

function formatRuleSummary(data: WorkflowNodeData): string {
  const rules = data.scheduleRules || [];
  if (rules.length === 0 && data.cron) return `Cron: ${data.cron}`;
  if (rules.length === 0) return "No schedule rules configured yet";
  const once = rules.filter(
    (r) => (r.triggerInterval || r.field) === "once"
  );
  if (once.length === rules.length && once.length > 0) {
    const past = once.every((r) => {
      if (!r.runAt) return false;
      return new Date(r.runAt).getTime() <= Date.now();
    });
    if (past) return `One-time schedule completed · ${data.timezone || "UTC"}`;
  }
  return `${rules.length} rule${rules.length > 1 ? "s" : ""} · timezone ${data.timezone || "UTC"}`;
}

/** Trigger chrome: test actions + publish messaging — parameters come from schema renderer. */
export function TriggerNodePanel({
  nodeType,
  data,
  workflowId,
  workflowStatus = "draft",
  runInput,
  onRunInputChange,
  onTestTrigger,
  onExecuteWorkflow,
  executing,
}: Props) {
  const isPublished = workflowStatus === "active";
  const webhookUrl = workflowId
    ? `${typeof window !== "undefined" ? window.location.origin : ""}/api/workflows/${workflowId}/webhook`
    : "/api/workflows/{id}/webhook";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {onTestTrigger && (
          <Button
            type="button"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            disabled={executing}
            onClick={onTestTrigger}
          >
            <Zap className="h-3.5 w-3.5" />
            Test trigger
          </Button>
        )}
        {onExecuteWorkflow && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 text-xs"
            disabled={executing}
            onClick={onExecuteWorkflow}
          >
            <Play className="h-3.5 w-3.5" />
            Execute workflow
          </Button>
        )}
      </div>

      {nodeType === "trigger" && (
        <>
          <div className="rounded-md border border-blue-500/25 bg-blue-500/10 px-3 py-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Manual trigger</span> — runs
            when you click Execute workflow or Test trigger.
          </div>
          <div>
            <Label className="text-xs">Message / run input</Label>
            <Textarea
              value={runInput}
              onChange={(e) => onRunInputChange(e.target.value)}
              rows={3}
              className="mt-1.5 bg-background text-xs"
              placeholder='e.g. "Summarize top keywords"'
            />
          </div>
        </>
      )}

      {nodeType === "schedule" && (
        <div
          className={
            isPublished
              ? "rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs"
              : "rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs"
          }
        >
          <div className="flex items-start gap-2">
            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div>
              {isPublished ? (
                <p>
                  <span className="font-medium text-emerald-800 dark:text-emerald-200">
                    Active schedule — auto-runs when due.
                  </span>{" "}
                  {formatRuleSummary(data)} Unpublish to pause.
                </p>
              ) : (
                <p>
                  <span className="font-medium text-amber-900 dark:text-amber-100">
                    Draft — schedule is paused and will not run automatically.
                  </span>{" "}
                  Publish from the toolbar to enable timed runs. Test trigger
                  still works.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {nodeType === "webhook" && (
        <>
          <div className="rounded-md border border-blue-500/25 bg-blue-500/10 px-3 py-2 text-xs text-muted-foreground">
            POST JSON to the URL below in production. Use{" "}
            <span className="font-medium text-foreground">Test trigger</span>{" "}
            {data.responseMode === "respondNode"
              ? "to run Respond mode in-editor (returns the custom HTTP body)."
              : "for a manual editor run."}
          </div>
          <div>
            <Label className="text-xs">Test request body (JSON)</Label>
            <Textarea
              value={runInput}
              onChange={(e) => onRunInputChange(e.target.value)}
              rows={3}
              className="mt-1.5 bg-background font-mono text-[11px]"
              placeholder='{"customerId":"cust_42"}'
            />
          </div>
          <div>
            <Label className="text-xs">Webhook URL</Label>
            <Textarea
              value={webhookUrl}
              readOnly
              rows={2}
              className="mt-1.5 font-mono text-[11px]"
            />
          </div>
        </>
      )}

      {nodeType === "workflowTrigger" && (
        <div className="rounded-md border border-blue-500/25 bg-blue-500/10 px-3 py-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Workflow trigger</span> —
          starts this workflow when another workflow calls it via Execute Workflow.
          Pair with exactly one Result node to make this workflow callable.
        </div>
      )}

      {nodeType === "errorTrigger" && (
        <div className="rounded-md border border-blue-500/25 bg-blue-500/10 px-3 py-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Error Trigger</span> —
          starts this workflow when another workflow fails and is configured to
          use this as its Error Workflow. Downstream nodes receive one item with{" "}
          <code className="text-[10px]">workflow</code>,{" "}
          <code className="text-[10px]">execution</code>, and{" "}
          <code className="text-[10px]">failure</code> fields. Test by failing a
          source workflow that points here — manual Test trigger uses an empty
          safe sample event.
        </div>
      )}
    </div>
  );
}
