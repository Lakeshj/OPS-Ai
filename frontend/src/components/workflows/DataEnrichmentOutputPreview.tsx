"use client";

import React from "react";
import { toast } from "sonner";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { WorkflowItem } from "@/modules/workflows/types";
import { resolveOutputPresentation } from "@/modules/workflows/outputPresentation";
import {
  formatDataEnrichmentHumanReadableCopy,
} from "@/modules/workflows/dataEnrichmentCopyResults";
import type { DataEnrichmentReadableBlock } from "@/modules/workflows/dataEnrichmentOutputPresentation";

type Props = {
  items?: WorkflowItem[];
  value?: unknown;
  className?: string;
};

export function DataEnrichmentOutputPreview({
  items,
  value,
  className,
}: Props) {
  const presentation = resolveOutputPresentation(
    value ?? { items: items || [] }
  );
  if (!presentation || presentation.provider !== "data_enrichment") return null;
  const blocks = presentation.blocks as DataEnrichmentReadableBlock[];
  if (!blocks.length) return null;
  const summary = blocks[0]!;
  const detailBlocks = blocks.slice(1, 6);
  const [copied, setCopied] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);

  const copyResults = async () => {
    try {
      const text = formatDataEnrichmentHumanReadableCopy(
        value ?? { items: items || [] }
      );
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
      data-data-enrichment-output-preview="true"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          Data Enrichment · Enriched Leads
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-1.5 text-[10px]"
          onClick={() => void copyResults()}
          title="Copy all enrichment results as plain text"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? "Copied" : "Copy Results"}
        </Button>
      </div>
      <div className="text-xs font-semibold text-foreground">{summary.title}</div>
      <p className="mt-1 text-[11px] text-muted-foreground">{summary.text}</p>
      {summary.listRows?.length ? (
        <ul className="mt-2 divide-y divide-border/50 rounded-md border border-border/60">
          {(expanded
            ? summary.listRows
            : summary.listRows.slice(0, 10)
          ).map((row) => (
            <li key={row.id} className="px-2 py-1.5 text-[11px]">
              <div className="font-medium text-foreground">{row.title}</div>
              {row.subtitle ? (
                <div className="text-muted-foreground">{row.subtitle}</div>
              ) : null}
              {row.metaBits?.length ? (
                <div className="text-[10px] text-muted-foreground">
                  {row.metaBits.join(" · ")}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {summary.listRows && summary.listRows.length > 10 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-1 h-6 px-1 text-[10px]"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show less" : `Show more (${summary.listRows.length - 10})`}
        </Button>
      ) : null}
      {detailBlocks.map((block) => (
        <div key={block.title} className="mt-3 border-t border-border/40 pt-2">
          <div className="text-[11px] font-semibold">{block.title}</div>
          <dl className="mt-1 grid gap-0.5">
            {block.lines.slice(0, 24).map((line) => (
              <div
                key={`${block.title}-${line.label}`}
                className="grid grid-cols-[9rem_1fr] gap-2 text-[10px]"
              >
                <dt className="text-muted-foreground">{line.label}</dt>
                <dd className="break-words text-foreground">{line.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}
