"use client";

import React, { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Pin, PinOff, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sortWorkflowRunSteps } from "@/modules/workflows/runStepDisplay";
import { workflowAlertCompact } from "@/modules/workflows/workflowAlertStyles";
import type {
  WorkflowDefinition,
  WorkflowErrorRouting,
  WorkflowRun,
  WorkflowRunStep,
} from "@/modules/workflows/types";
import {
  ErrorRoutingSummary,
  ErrorRunBadge,
} from "./ErrorRoutingSummary";
import {
  looksLikeMarkdownProse,
  plainPreview,
  WorkflowProseContent,
} from "./WorkflowProseContent";
import { InstagramOutputPreview } from "./InstagramOutputPreview";
import { MetaAdsOutputPreview } from "./MetaAdsOutputPreview";
import { FacebookPageOutputPreview } from "./FacebookPageOutputPreview";
import { LinkedInLeadOutputPreview } from "./LinkedInLeadOutputPreview";
import { DataEnrichmentOutputPreview } from "./DataEnrichmentOutputPreview";
import { LeadDiscoveryOutputPreview } from "./LeadDiscoveryOutputPreview";
import { resolveOutputPresentation } from "@/modules/workflows/outputPresentation";
import {
  formatLinkedInLeadHumanReadableCopy,
  shouldCopyLinkedInLeadHumanReadable,
} from "@/modules/workflows/linkedinLeadCopyResults";
import {
  formatLeadDiscoveryHumanReadableCopy,
  shouldCopyLeadDiscoveryHumanReadable,
} from "@/modules/workflows/leadDiscoveryCopyResults";
import {
  formatDataEnrichmentHumanReadableCopy,
  shouldCopyDataEnrichmentHumanReadable,
} from "@/modules/workflows/dataEnrichmentCopyResults";
import { prettyJson } from "@/modules/workflows/inspectorViewModel";

/** Clipboard payload for Final/step Copy — LinkedIn leads use plain text. */
function resolveCopyClipboardValue(value: unknown): string {
  // Enrichment must win over LinkedIn — enriched items keep upstream _meta.
  if (shouldCopyDataEnrichmentHumanReadable(value)) {
    return formatDataEnrichmentHumanReadableCopy(value);
  }
  if (shouldCopyLinkedInLeadHumanReadable(value)) {
    return formatLinkedInLeadHumanReadableCopy(value);
  }
  if (shouldCopyLeadDiscoveryHumanReadable(value)) {
    return formatLeadDiscoveryHumanReadableCopy(value);
  }
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

export type WorkflowResultsPanelProps = {
  latestRun?: WorkflowRun | null;
  /** Optional graph for timestamp-tie ordering (not canvas position). */
  definition?: WorkflowDefinition | null;
  errorRouting?: WorkflowErrorRouting | null;
  formatStepOutput: (output: unknown) => string;
  onSelectStepNode?: (nodeId: string) => void;
  onTogglePin?: (nodeId: string) => void;
  isPinned?: (nodeId: string) => boolean;
  onResumeRun?: () => void | Promise<void>;
  resuming?: boolean;
};

type Props = WorkflowResultsPanelProps & {
  open: boolean;
  onClose: () => void;
};

type StepInput = {
  nodeType?: string;
  nodeData?: Record<string, unknown>;
  contextInput?: unknown;
  incoming?: Record<string, unknown>;
  resolved?: Record<string, unknown> | null;
};

const isMultiline = (value: unknown) =>
  typeof value === "string" && (value.includes("\n") || value.length > 80);

function CopyButton({
  value,
  label,
  buttonLabel,
}: {
  value: unknown;
  label: string;
  /** Override visible button text (e.g. "Copy Results" for LinkedIn). */
  buttonLabel?: string;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    const text = resolveCopyClipboardValue(value);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Clipboard not available");
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-6 gap-1 px-1.5 text-[10px]"
      onClick={copy}
      title={`Copy ${label}`}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {copied ? "Copied" : buttonLabel || "Copy"}
    </Button>
  );
}

function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre className="max-h-64 overflow-auto rounded bg-muted/60 p-2 text-[11px] leading-snug whitespace-pre-wrap break-words">
      {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}

/** Resolved values read best as labelled fields, with prompts kept verbatim. */
function ResolvedFields({ resolved }: { resolved: Record<string, unknown> }) {
  const entries = Object.entries(resolved);
  if (entries.length === 0) return null;

  return (
    <div className="space-y-1.5">
      {entries.map(([key, value]) => (
        <div key={key}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {key}
            </span>
            {isMultiline(value) && <CopyButton value={value} label={key} />}
          </div>
          {isMultiline(value) || typeof value === "object" ? (
            <JsonBlock value={value} />
          ) : (
            <div className="break-words rounded bg-muted/60 px-2 py-1 text-[11px]">
              {String(value === "" ? "(empty)" : value)}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function StepDetails({
  step,
  formatStepOutput,
  onTogglePin,
  pinned,
}: {
  step: WorkflowRunStep;
  formatStepOutput: (output: unknown) => string;
  onTogglePin?: (nodeId: string) => void;
  pinned?: boolean;
}) {
  const [tab, setTab] = useState<"input" | "output">("input");
  const input = (step.input || {}) as StepInput;
  const resolved = input.resolved || null;
  const incoming = input.incoming || {};
  const incomingIds = Object.keys(incoming);
  const outputSummary =
    step.output != null ? formatStepOutput(step.output) : "";
  const outputPresentation =
    step.output != null ? resolveOutputPresentation(step.output) : null;
  const showPresentedOutput =
    outputPresentation?.provider === "instagram" ||
    outputPresentation?.provider === "meta_ads" ||
    outputPresentation?.provider === "facebook_page" ||
    outputPresentation?.provider === "data_enrichment" ||
    outputPresentation?.provider === "linkedin_lead_discovery" ||
    outputPresentation?.provider === "meta_lead_discovery" ||
    outputPresentation?.provider === "x_lead_discovery";
  const showProseOutput =
    Boolean(outputSummary) &&
    !showPresentedOutput &&
    looksLikeMarkdownProse(outputSummary);

  const liveProgress =
    input && typeof input === "object" && (input as { progress?: unknown }).progress
      ? ((input as { progress?: Record<string, unknown> }).progress as Record<
          string,
          unknown
        >)
      : null;

  return (
    <div className="mt-2 border-t pt-2">
      {liveProgress && step.status === "running" ? (
        <div className="mb-2 rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 text-[11px] text-foreground">
          <div className="font-medium">
            {String(liveProgress.stage || "processing")}
            {liveProgress.percent != null ? ` · ${liveProgress.percent}%` : ""}
          </div>
          <div className="text-muted-foreground">
            processed {String(liveProgress.processed ?? 0)}
            {liveProgress.inputCount != null
              ? ` / ${String(liveProgress.inputCount)}`
              : ""}
            {" · "}remaining {String(liveProgress.remaining ?? "—")}
            {" · "}enriched {String(liveProgress.enriched ?? 0)}
            {" · "}skipped {String(liveProgress.skipped ?? 0)}
            {" · "}failed {String(liveProgress.failed ?? 0)}
          </div>
        </div>
      ) : null}
      <div className="mb-2 flex items-center gap-1">
        <Button
          type="button"
          size="sm"
          variant={tab === "input" ? "secondary" : "ghost"}
          className="h-6 px-2 text-[11px]"
          onClick={() => setTab("input")}
        >
          Input
        </Button>
        <Button
          type="button"
          size="sm"
          variant={tab === "output" ? "secondary" : "ghost"}
          className="h-6 px-2 text-[11px]"
          onClick={() => setTab("output")}
        >
          Output
        </Button>
        <div className="ml-auto flex items-center gap-1">
          {onTogglePin && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-1.5 text-[10px]"
              onClick={() => onTogglePin(step.nodeId)}
              title={
                pinned
                  ? "Stop reusing this output"
                  : "Reuse this output on the next runs instead of calling again"
              }
            >
              {pinned ? (
                <PinOff className="h-3 w-3" />
              ) : (
                <Pin className="h-3 w-3" />
              )}
              {pinned ? "Unpin" : "Pin"}
            </Button>
          )}
          <CopyButton
            value={
              tab === "input"
                ? step.input
                : outputPresentation?.original ?? step.output
            }
            label={
              tab === "output" &&
              outputPresentation?.provider === "linkedin_lead_discovery"
                ? "results"
                : tab === "output"
                  ? "output JSON"
                  : tab
            }
            buttonLabel={
              tab === "output" &&
              outputPresentation?.provider === "linkedin_lead_discovery"
                ? "Copy Results"
                : undefined
            }
          />
        </div>
      </div>

      {tab === "input" ? (
        <div className="space-y-3">
          {resolved ? (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase text-muted-foreground">
                Resolved (what this node actually used)
              </div>
              <ResolvedFields resolved={resolved} />
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              No resolved values recorded for this node type.
            </p>
          )}

          {incomingIds.length > 0 && (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase text-muted-foreground">
                Incoming from {incomingIds.join(", ")}
              </div>
              <JsonBlock value={incoming} />
            </div>
          )}

          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase text-muted-foreground">
              Run input
            </div>
            <JsonBlock value={input.contextInput ?? null} />
          </div>
        </div>
      ) : showPresentedOutput && outputPresentation ? (
        <div className="space-y-2">
          {outputPresentation.provider === "instagram" ? (
            <InstagramOutputPreview
              value={step.output}
              items={outputPresentation.workflowItems}
              showTechnicalHint={false}
              className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
            />
          ) : outputPresentation.provider === "meta_ads" ? (
            <MetaAdsOutputPreview
              value={step.output}
              items={outputPresentation.workflowItems}
              showTechnicalHint={false}
              className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
            />
          ) : outputPresentation.provider === "facebook_page" ? (
            <FacebookPageOutputPreview
              value={step.output}
              items={outputPresentation.workflowItems}
              showTechnicalHint={false}
              className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
            />
          ) : outputPresentation.provider === "data_enrichment" ? (
            <DataEnrichmentOutputPreview
              value={step.output}
              items={outputPresentation.workflowItems}
              className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
            />
          ) : outputPresentation.provider === "linkedin_lead_discovery" ? (
            <LinkedInLeadOutputPreview
              value={step.output}
              items={outputPresentation.workflowItems}
              showTechnicalHint={false}
              className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
            />
          ) : (
            <LeadDiscoveryOutputPreview
              value={step.output}
              items={outputPresentation.workflowItems}
              showTechnicalHint={false}
              className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
            />
          )}
          <details className="text-[10px] text-muted-foreground">
            <summary className="cursor-pointer">Raw JSON</summary>
            <JsonBlock value={step.output ?? null} />
          </details>
        </div>
      ) : showProseOutput ? (
        <div className="space-y-2">
          <WorkflowProseContent text={outputSummary} />
          <details className="text-[10px] text-muted-foreground">
            <summary className="cursor-pointer">Raw JSON</summary>
            <JsonBlock value={step.output ?? null} />
          </details>
        </div>
      ) : (
        <JsonBlock value={step.output ?? null} />
      )}
    </div>
  );
}

/** Shared results body — used by the centered dialog and legacy sidebar. */
export function WorkflowResultsPanel({
  latestRun,
  definition,
  errorRouting,
  formatStepOutput,
  onSelectStepNode,
  onTogglePin,
  isPinned,
  onResumeRun,
  resuming,
}: WorkflowResultsPanelProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const waitMode = latestRun?.wait?.resumeMode;
  const externalToken = latestRun?.wait?.externalResumeToken;

  const orderedSteps = useMemo(
    () =>
      sortWorkflowRunSteps(latestRun?.steps || [], {
        definition: definition ?? null,
      }),
    [latestRun?.steps, definition]
  );

  const finalResultText =
    latestRun?.output != null && latestRun.status === "succeeded"
      ? formatStepOutput(latestRun.output)
      : null;
  const finalPresentation =
    latestRun?.output != null && latestRun.status === "succeeded"
      ? resolveOutputPresentation(latestRun.output)
      : null;
  const finalRawJson =
    latestRun?.output != null && latestRun.status === "succeeded"
      ? prettyJson(latestRun.output)
      : null;

  const waitingLabel = (() => {
    if (!latestRun || latestRun.status !== "waiting") return null;
    if (latestRun.waitingReason === "child_run") {
      return "Waiting for child workflow";
    }
    if (waitMode === "manual") return "Waiting for manual resume";
    if (waitMode === "external") return "Waiting for external signal";
    if (latestRun.resumeAt) {
      return `Waiting until ${new Date(latestRun.resumeAt).toLocaleString()}`;
    }
    return "Workflow is waiting";
  })();

  const copyExternalUrl = async () => {
    if (!externalToken) return;
    const base =
      typeof window !== "undefined"
        ? `${window.location.origin}/api/workflow-resume`
        : "/api/workflow-resume";
    // Instructive curl-style payload — token never placed in query string.
    const text = `POST ${base}\nContent-Type: application/json\n\n${JSON.stringify({ token: externalToken }, null, 2)}`;
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Resume request copied");
    } catch {
      toast.error("Clipboard not available");
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 py-1">
        {!latestRun ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            No runs yet. Execute the workflow to see results here.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span
                className={
                  latestRun.status === "succeeded"
                    ? "rounded-full bg-emerald-500/15 px-2 py-0.5 text-emerald-700 dark:text-emerald-300"
                    : latestRun.status === "failed"
                      ? "rounded-full bg-destructive/15 px-2 py-0.5 text-destructive"
                      : latestRun.status === "waiting"
                        ? "rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-800 dark:text-amber-200"
                        : "rounded-full bg-muted px-2 py-0.5 text-muted-foreground"
                }
              >
                {latestRun.status === "waiting" &&
                latestRun.waitingReason === "child_run"
                  ? "Waiting for child"
                  : latestRun.status}
              </span>
              {latestRun.isSubworkflow && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                  Sub-workflow
                </span>
              )}
              <ErrorRunBadge
                hasErrorDispatch={latestRun.hasErrorDispatch}
                isErrorHandler={latestRun.isErrorHandler}
              />
              {(latestRun.childRunCount ?? 0) > 0 && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                  {latestRun.childRunCount} child run
                  {latestRun.childRunCount === 1 ? "" : "s"}
                </span>
              )}
              {waitingLabel && (
                <span className="text-xs text-muted-foreground">
                  {waitingLabel}
                  {latestRun.waitingNodeId
                    ? ` · ${latestRun.waitingNodeId}`
                    : ""}
                </span>
              )}
              {latestRun.status !== "waiting" &&
                latestRun.wait?.resumeMechanism && (
                  <span className="text-xs text-muted-foreground">
                    Resumed via {latestRun.wait.resumeMechanism}
                    {latestRun.wait.signalledAt
                      ? ` · ${new Date(latestRun.wait.signalledAt).toLocaleString()}`
                      : ""}
                  </span>
                )}
            </div>

            {latestRun.status === "waiting" && waitMode === "manual" && onResumeRun && (
              <Button
                type="button"
                size="sm"
                disabled={resuming}
                onClick={() => void onResumeRun()}
              >
                {resuming ? "Resuming…" : "Resume execution"}
              </Button>
            )}

            {latestRun.status === "waiting" &&
              waitMode === "external" &&
              externalToken && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copyExternalUrl()}
                >
                  <Copy className="mr-1.5 h-3.5 w-3.5" />
                  Copy resume request
                </Button>
              )}

            {latestRun.error && (
              <div
                className={cn(
                  workflowAlertCompact("error"),
                  "whitespace-pre-wrap text-sm"
                )}
              >
                {latestRun.error}
              </div>
            )}

            <ErrorRoutingSummary routing={errorRouting} />

            {finalResultText != null && (
              <div className="rounded-md border border-emerald-500/20 bg-emerald-500/5 p-3">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold uppercase text-muted-foreground">
                    Final result
                  </div>
                  <CopyButton
                    value={
                      // LinkedIn → human-readable results; others → structured JSON.
                      // Never copy Markdown/summary preview text.
                      latestRun?.output ??
                      finalPresentation?.original ??
                      finalRawJson ??
                      finalResultText
                    }
                    label={
                      finalPresentation?.provider === "data_enrichment" ||
                      finalPresentation?.provider ===
                        "linkedin_lead_discovery" ||
                      finalPresentation?.provider === "meta_lead_discovery" ||
                      finalPresentation?.provider === "x_lead_discovery"
                        ? "results"
                        : "final result JSON"
                    }
                    buttonLabel={
                      finalPresentation?.provider === "data_enrichment" ||
                      finalPresentation?.provider ===
                        "linkedin_lead_discovery" ||
                      finalPresentation?.provider === "meta_lead_discovery" ||
                      finalPresentation?.provider === "x_lead_discovery"
                        ? "Copy Results"
                        : undefined
                    }
                  />
                </div>
                {finalPresentation?.provider === "instagram" ||
                finalPresentation?.provider === "meta_ads" ||
                finalPresentation?.provider === "facebook_page" ||
                finalPresentation?.provider === "data_enrichment" ||
                finalPresentation?.provider === "linkedin_lead_discovery" ||
                finalPresentation?.provider === "meta_lead_discovery" ||
                finalPresentation?.provider === "x_lead_discovery" ? (
                  <div className="space-y-2">
                    {finalPresentation.provider === "instagram" ? (
                      <InstagramOutputPreview
                        value={latestRun?.output}
                        items={finalPresentation.workflowItems}
                        showTechnicalHint={false}
                        className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
                      />
                    ) : finalPresentation.provider === "meta_ads" ? (
                      <MetaAdsOutputPreview
                        value={latestRun?.output}
                        items={finalPresentation.workflowItems}
                        showTechnicalHint={false}
                        className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
                      />
                    ) : finalPresentation.provider === "facebook_page" ? (
                      <FacebookPageOutputPreview
                        value={latestRun?.output}
                        items={finalPresentation.workflowItems}
                        showTechnicalHint={false}
                        className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
                      />
                    ) : finalPresentation.provider === "data_enrichment" ? (
                      <DataEnrichmentOutputPreview
                        value={latestRun?.output}
                        items={finalPresentation.workflowItems}
                        className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
                      />
                    ) : finalPresentation.provider === "linkedin_lead_discovery" ? (
                      <LinkedInLeadOutputPreview
                        value={latestRun?.output}
                        items={finalPresentation.workflowItems}
                        showTechnicalHint={false}
                        className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
                      />
                    ) : (
                      <LeadDiscoveryOutputPreview
                        value={latestRun?.output}
                        items={finalPresentation.workflowItems}
                        showTechnicalHint={false}
                        className="rounded-md border border-border/60 bg-background/50 px-3 py-2"
                      />
                    )}
                    {finalRawJson ? (
                      <details className="rounded-md border border-border/50 bg-muted/30">
                        <summary className="cursor-pointer px-2 py-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                          JSON / Raw data
                        </summary>
                        <pre className="max-h-64 overflow-auto border-t border-border/40 p-2 font-mono text-[11px] leading-snug whitespace-pre-wrap break-words">
                          {finalRawJson}
                        </pre>
                      </details>
                    ) : null}
                  </div>
                ) : (
                  <WorkflowProseContent text={finalResultText} />
                )}
              </div>
            )}

            {orderedSteps.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase text-muted-foreground">
                  Steps
                </div>
                {orderedSteps.map((step, index) => {
                  const isOpen = expanded === step.id;
                  return (
                    <div
                      key={step.id}
                      className={cn(
                        "rounded-md border p-2.5",
                        step.status === "failed" && "border-destructive/40"
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          className="min-w-0 flex-1 text-left"
                          onClick={() => onSelectStepNode?.(step.nodeId)}
                        >
                          <div className="flex items-center gap-1.5 text-xs">
                            <span className="font-medium capitalize">
                              {index + 1}. {step.nodeType}
                            </span>
                            <span
                              className={
                                step.status === "failed"
                                  ? "text-destructive"
                                  : "text-muted-foreground"
                              }
                            >
                              {step.status}
                            </span>
                            {typeof step.attempts === "number" &&
                              step.attempts > 1 && (
                                <span className="rounded bg-amber-500/15 px-1 text-[10px] text-amber-700 dark:text-amber-300">
                                  {step.attempts} attempts
                                </span>
                              )}
                          </div>
                          <div className="truncate text-[10px] text-muted-foreground">
                            {step.nodeId}
                          </div>
                        </button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 shrink-0 gap-1 px-1.5 text-[10px]"
                          onClick={() => setExpanded(isOpen ? null : step.id)}
                        >
                          {isOpen ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronRight className="h-3 w-3" />
                          )}
                          {isOpen ? "Hide" : "Inspect"}
                        </Button>
                      </div>

                      {step.error && (
                        <div
                          className={cn(
                            workflowAlertCompact("error"),
                            "mt-1 text-xs whitespace-pre-wrap"
                          )}
                        >
                          {step.error}
                        </div>
                      )}

                      {!isOpen &&
                        step.output != null &&
                        step.status === "succeeded" && (
                          <div className="mt-1 line-clamp-3 whitespace-pre-wrap text-sm">
                            {plainPreview(formatStepOutput(step.output))}
                          </div>
                        )}

                      {isOpen && (
                        <StepDetails
                          step={step}
                          formatStepOutput={formatStepOutput}
                          onTogglePin={onTogglePin}
                          pinned={isPinned?.(step.nodeId)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
    </div>
  );
}

/** @deprecated Prefer WorkflowResultsDialog — kept for reference only. */
export function WorkflowResultsSidebar({
  open,
  onClose,
  ...panelProps
}: Props) {
  if (!open) return null;

  return (
    <aside
      className={cn(
        "absolute inset-y-0 right-0 z-30 flex w-[min(100%,24rem)] flex-col border-l bg-card shadow-xl sm:w-96",
        "max-h-full"
      )}
      role="dialog"
      aria-label="Workflow Results"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2.5">
        <div className="text-sm font-semibold">Results</div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          onClick={onClose}
          aria-label="Close Results"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 px-3 py-3">
        <WorkflowResultsPanel {...panelProps} />
      </div>
    </aside>
  );
}

export default WorkflowResultsSidebar;
