"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CredentialPicker } from "./CredentialPicker";
import { workflowCredentialsApi } from "@/modules/workflows/api";
import type { ParamDescriptor } from "@/modules/workflows/nodeContract";
import type { WorkflowNodeData } from "@/modules/workflows/types";

type Kind = "meta" | "x";

type Category = { id: string; label: string; keywords: string[] };

type Props = {
  kind: Kind;
  param: ParamDescriptor;
  values: WorkflowNodeData;
  onChange: (patch: WorkflowNodeData) => void;
  workspaceId?: string;
};

export function LeadDiscoveryFields({
  kind,
  values,
  onChange,
  workspaceId,
}: Props) {
  const [categories, setCategories] = useState<Category[]>([]);
  const [capabilityNote, setCapabilityNote] = useState<string>("");
  const [usageNote, setUsageNote] = useState<string>("");
  const [usage, setUsage] = useState<{
    free?: { usedUsd?: number; limitUsd?: number; usedPercent?: number | null } | null;
    paid?: { usedUsd?: number; limitUsd?: number; usedPercent?: number | null; available?: boolean; reason?: string } | null;
    sharedAllowance?: boolean;
  } | null>(null);
  const operation = String(values.operation || "discover_by_category");
  const provider = String(values.dataProvider || "apify");
  const selected = new Set(
    Array.isArray(values.categoryIds) ? values.categoryIds.map(String) : []
  );

  useEffect(() => {
    const load =
      kind === "x"
        ? workflowCredentialsApi.getXLeadDiscoveryCatalog()
        : workflowCredentialsApi.getMetaLeadDiscoveryCatalog();
    load
      .then((cat) => {
        setCategories(cat.library?.categories || []);
        const blocked = (cat.providers || []).find(
          (p) => p.id === provider && p.supported === false
        );
        setCapabilityNote(blocked?.reason || "");
      })
      .catch(() => setCategories([]));
  }, [kind, provider]);

  useEffect(() => {
    const cred = String(values.apifyCredentialId || "").trim();
    if (!workspaceId || !cred || provider !== "apify") {
      setUsageNote("");
      setUsage(null);
      return;
    }
    workflowCredentialsApi
      .getLeadDiscoveryApifyUsage({
        credentialId: cred,
        workspaceId,
        product: kind,
      })
      .then((status) => {
        if (!status.available) {
          setUsage(null);
          setUsageNote(status.reason || "Usage unavailable.");
          return;
        }
        setUsage({
          free: status.free,
          paid: status.paid as {
            usedUsd?: number;
            limitUsd?: number;
            usedPercent?: number | null;
            available?: boolean;
            reason?: string;
          } | null,
          sharedAllowance: status.sharedAllowance,
        });
        setUsageNote(
          "Shared monthly Apify allowance with LinkedIn Lead Discovery. Concurrent runs share the same remaining budget — this node does not add a second quota."
        );
      })
      .catch((err) => {
        setUsage(null);
        setUsageNote(err instanceof Error ? err.message : "Usage unavailable.");
      });
  }, [kind, workspaceId, values.apifyCredentialId, provider]);

  const keywordPreview = useMemo(() => {
    const extra = Array.isArray(values.additionalKeywords)
      ? values.additionalKeywords
      : String(values.additionalKeywords || "")
          .split(/\n|,/)
          .map((s) => s.trim())
          .filter(Boolean);
    if (operation === "discover_by_category") {
      return categories
        .filter((c) => selected.has(c.id))
        .flatMap((c) => c.keywords)
        .concat(extra)
        .slice(0, 12);
    }
    const custom = Array.isArray(values.customKeywords)
      ? values.customKeywords
      : String(values.customKeywords || "")
          .split(/\n/)
          .map((s) => s.trim())
          .filter(Boolean);
    return custom.concat(extra).slice(0, 12);
  }, [
    operation,
    categories,
    selected,
    values.additionalKeywords,
    values.customKeywords,
  ]);

  const patch = (partial: Partial<WorkflowNodeData>) =>
    onChange({ ...values, ...partial });

  const isDetails = operation === "get_post_details";
  const isCustom =
    operation === "discover_by_custom_keywords" || operation === "search_posts";

  return (
    <div className="space-y-3">
      {kind === "meta" && (
        <p className="text-[11px] text-muted-foreground">
          Lead discovery for public Facebook/Instagram posts. Use Facebook Page
          or Instagram Native for accounts you manage, and Meta Ads for
          advertising analytics.
        </p>
      )}
      {kind === "x" && (
        <p className="text-[11px] text-muted-foreground">
          Lead discovery for public X posts. This is not X account management
          or ads.
        </p>
      )}
      {capabilityNote ? (
        <p className="text-[11px] text-destructive">{capabilityNote}</p>
      ) : null}

      {provider === "apify" && (
        <>
          {workspaceId ? (
            <CredentialPicker
              workspaceId={workspaceId}
              value={String(values.apifyCredentialId || "")}
              onChange={(apifyCredentialId) => patch({ apifyCredentialId })}
              label="Apify credential"
              allowedTypes={["apify"]}
            />
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Open this workflow in a workspace to manage Apify credentials.
            </p>
          )}
          <div>
            <Label className="text-xs">Billing mode</Label>
            <Select
              value={String(values.apifyBillingMode || "free")}
              onValueChange={(apifyBillingMode) => patch({ apifyBillingMode })}
            >
              <SelectTrigger className="mt-1 h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="free">Free (shared monthly allowance)</SelectItem>
                <SelectItem value="paid">Paid (same shared allowance, paid plan required)</SelectItem>
              </SelectContent>
            </Select>
            {usageNote ? (
              <p className="mt-1 text-[10px] text-muted-foreground">{usageNote}</p>
            ) : null}
            {usage?.free ? (
              <UsageBar
                title="Shared allowance"
                usedUsd={usage.free.usedUsd}
                limitUsd={usage.free.limitUsd}
                usedPercent={usage.free.usedPercent}
              />
            ) : null}
            {usage?.paid && usage.paid.available !== false ? (
              <UsageBar
                title="Account charge cap"
                usedUsd={usage.paid.usedUsd}
                limitUsd={usage.paid.limitUsd}
                usedPercent={usage.paid.usedPercent}
              />
            ) : usage?.paid?.reason ? (
              <p className="mt-1 text-[10px] text-muted-foreground">{usage.paid.reason}</p>
            ) : null}
          </div>
        </>
      )}

      {isDetails ? (
        <div>
          <Label className="text-xs">Post URL</Label>
          <Input
            className="mt-1 h-8 text-xs"
            value={String(values.postUrl || "")}
            onChange={(e) => patch({ postUrl: e.target.value })}
            placeholder={kind === "x" ? "https://x.com/..." : "https://..."}
          />
        </div>
      ) : (
        <>
          {operation === "discover_by_category" && (
            <div>
              <Label className="text-xs">Service categories</Label>
              <div className="mt-1 flex flex-wrap gap-1">
                {categories.map((c) => {
                  const on = selected.has(c.id);
                  return (
                    <Button
                      key={c.id}
                      type="button"
                      size="sm"
                      variant={on ? "default" : "outline"}
                      className="h-7 px-2 text-[10px]"
                      onClick={() => {
                        const next = new Set(selected);
                        if (on) next.delete(c.id);
                        else next.add(c.id);
                        patch({ categoryIds: [...next] });
                      }}
                    >
                      {c.label}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
          {isCustom && (
            <div>
              <Label className="text-xs">Keywords (one per line)</Label>
              <textarea
                className="mt-1 w-full rounded-md border bg-background p-2 text-xs"
                rows={4}
                value={
                  Array.isArray(values.customKeywords)
                    ? values.customKeywords.join("\n")
                    : String(values.customKeywords || "")
                }
                onChange={(e) =>
                  patch({
                    customKeywords: e.target.value
                      .split(/\n/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            </div>
          )}
          <div>
            <Label className="text-xs">Additional include keywords</Label>
            <Input
              className="mt-1 h-8 text-xs"
              value={
                Array.isArray(values.additionalKeywords)
                  ? values.additionalKeywords.join(", ")
                  : String(values.additionalKeywords || "")
              }
              onChange={(e) =>
                patch({
                  additionalKeywords: e.target.value
                    .split(/,|\n/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
          </div>
          <div>
            <Label className="text-xs">Exclude keywords</Label>
            <Input
              className="mt-1 h-8 text-xs"
              value={
                Array.isArray(values.excludeKeywords)
                  ? values.excludeKeywords.join(", ")
                  : String(values.excludeKeywords || "")
              }
              onChange={(e) =>
                patch({
                  excludeKeywords: e.target.value
                    .split(/,|\n/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
          </div>
          <label className="flex items-center gap-2 text-[11px]">
            <input
              type="checkbox"
              checked={values.intentExpansion === true}
              onChange={(e) => patch({ intentExpansion: e.target.checked })}
            />
            Expand with 15 intent variations
          </label>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Publication date</Label>
              <Select
                value={String(values.publicationPeriod || "past-week")}
                onValueChange={(publicationPeriod) => patch({ publicationPeriod })}
              >
                <SelectTrigger className="mt-1 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="past-day">Past day</SelectItem>
                  <SelectItem value="past-week">Past week</SelectItem>
                  <SelectItem value="past-month">Past month</SelectItem>
                  <SelectItem value="any">Any time (where supported)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Sort</Label>
              <Select
                value={String(values.sortBy || "recent")}
                onValueChange={(sortBy) => patch({ sortBy })}
              >
                <SelectTrigger className="mt-1 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="recent">Most recent</SelectItem>
                  <SelectItem value="relevant">Most relevant</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label className="text-xs">Max results</Label>
              <Input
                type="number"
                min={1}
                max={100}
                className="mt-1 h-8 text-xs"
                value={Number(values.maxResults || 25)}
                onChange={(e) =>
                  patch({ maxResults: Number(e.target.value) || 25 })
                }
              />
            </div>
          {keywordPreview.length > 0 && (
            <p className="text-[10px] text-muted-foreground">
              Keyword preview: {keywordPreview.join(" · ")}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function UsageBar({
  title,
  usedUsd,
  limitUsd,
  usedPercent,
}: {
  title: string;
  usedUsd?: number;
  limitUsd?: number;
  usedPercent?: number | null;
}) {
  const used =
    usedPercent == null ? null : Math.min(100, Math.max(0, Number(usedPercent)));
  return (
    <div className="mt-2 space-y-1">
      <div className="text-[11px] font-medium">{title}</div>
      <div className="h-2 w-full overflow-hidden rounded bg-muted">
        <div
          className="h-full bg-foreground/70"
          style={{ width: `${used == null ? 0 : used}%` }}
        />
      </div>
      <p className="text-[10px] text-muted-foreground">
        {used == null
          ? "Usage percent unavailable (not fabricated)."
          : `${used}% used`}
        {usedUsd != null && limitUsd != null
          ? ` · $${Number(usedUsd).toFixed(2)} / $${Number(limitUsd).toFixed(2)}`
          : ""}
      </p>
    </div>
  );
}
