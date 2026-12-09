"use client";

import React from "react";
import { toast } from "sonner";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { WorkflowItem } from "@/modules/workflows/types";
import {
  LEAD_DISCOVERY_LIST_PREVIEW_ROWS,
  type LeadDiscoveryReadableBlock,
} from "@/modules/workflows/leadDiscoveryOutputPresentation";
import { formatLeadDiscoveryHumanReadableCopy } from "@/modules/workflows/leadDiscoveryCopyResults";
import { resolveOutputPresentation } from "@/modules/workflows/outputPresentation";

type Props = {
  items?: WorkflowItem[];
  value?: unknown;
  className?: string;
  showTechnicalHint?: boolean;
};

export function LeadDiscoveryOutputPreview({
  items,
  value,
  className,
  showTechnicalHint = true,
}: Props) {
  const resolved = resolveLead(items, value);
  if (!resolved) return null;
  const { block, title } = resolved;
  const rows = block.listRows || [];
  const [expanded, setExpanded] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const needsCollapse = rows.length > LEAD_DISCOVERY_LIST_PREVIEW_ROWS;
  const visible =
    needsCollapse && !expanded
      ? rows.slice(0, LEAD_DISCOVERY_LIST_PREVIEW_ROWS)
      : rows;
  const hidden = Math.max(0, rows.length - LEAD_DISCOVERY_LIST_PREVIEW_ROWS);

  const copyResults = async () => {
    try {
      const text = formatLeadDiscoveryHumanReadableCopy(value, items);
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Clipboard not available");
    }
  };

  return (
    <div
      className={
        className ||
        "shrink-0 rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2"
      }
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          {title}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-1.5 text-[10px]"
          onClick={() => void copyResults()}
          title="Copy all results as plain text"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? "Copied" : "Copy Results"}
        </Button>
      </div>
      <ul className="mt-2 divide-y divide-border/50 rounded-md border border-border/60">
        {visible.map((row) => (
          <li key={row.id} className="space-y-0.5 px-2.5 py-2">
            <div className="text-xs font-medium text-foreground">{row.title}</div>
            {row.subtitle ? (
              <div className="text-[10px] text-muted-foreground">{row.subtitle}</div>
            ) : null}
            {row.metaBits?.length ? (
              <div className="text-[10px] text-muted-foreground">
                {row.metaBits.join(" · ")}
              </div>
            ) : null}
            {row.permalink ? (
              <a
                href={row.permalink}
                target="_blank"
                rel="noreferrer noopener"
                className="text-[11px] text-muted-foreground underline-offset-2 hover:underline"
              >
                Open post
              </a>
            ) : null}
          </li>
        ))}
      </ul>
      {needsCollapse ? (
        <button
          type="button"
          className="mt-2 text-[11px] text-muted-foreground underline-offset-2 hover:underline"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show less" : `Show ${hidden} more`}
        </button>
      ) : null}
      {showTechnicalHint ? (
        <p className="mt-2 text-[10px] text-muted-foreground">
          Public-post opportunities. Check Qualified lead / Relevance labels and
          executed qualification mode in diagnostics. Raw JSON remains available
          to downstream nodes.
        </p>
      ) : null}
    </div>
  );
}

function resolveLead(
  items: WorkflowItem[] | undefined,
  value: unknown
): { block: LeadDiscoveryReadableBlock; title: string } | null {
  const tryValue = value !== undefined ? resolveOutputPresentation(value) : null;
  const fromItems = items?.length ? resolveOutputPresentation(items) : null;
  const resolved =
    tryValue?.provider === "meta_lead_discovery" ||
    tryValue?.provider === "x_lead_discovery"
      ? tryValue
      : fromItems?.provider === "meta_lead_discovery" ||
          fromItems?.provider === "x_lead_discovery"
        ? fromItems
        : null;
  if (!resolved?.blocks?.length) return null;
  const title =
    resolved.provider === "x_lead_discovery" ? "X Lead Discovery" : "Meta Lead Discovery";
  return { block: resolved.blocks[0] as LeadDiscoveryReadableBlock, title };
}
