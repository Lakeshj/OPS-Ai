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
import type {
  WorkflowCredentialType,
  WorkflowNodeData,
} from "@/modules/workflows/types";

type FieldDef = {
  id: string;
  label: string;
  group: string;
  mayConsumeCredits?: boolean;
  estimated?: boolean;
  supported?: boolean;
  availabilityLabel?: string;
};

type UsageBucket = {
  usedUsd?: number | null;
  remainingUsd?: number | null;
  limitUsd?: number | null;
  usedPercent?: number | null;
  remainingPercent?: number | null;
  available?: boolean;
  infinite?: boolean;
  reason?: string;
  label?: string;
} | null;

type UsageState = {
  available: boolean;
  connected?: boolean;
  reason?: string;
  code?: string;
  allowanceNote?: string;
  refreshedAt?: string;
  sharedAllowance?: boolean;
  credentialInvalid?: boolean;
  free: UsageBucket;
  paid: UsageBucket;
};

type Props = {
  param: ParamDescriptor;
  values: WorkflowNodeData;
  onChange: (patch: WorkflowNodeData) => void;
  workspaceId?: string;
};

const INPUT_KEYS: Array<{ key: string; label: string; placeholder: string }> = [
  { key: "fullName", label: "Full name", placeholder: "author.name" },
  {
    key: "linkedinProfileUrl",
    label: "LinkedIn profile URL",
    placeholder: "author.profileUrl",
  },
  { key: "companyName", label: "Company name", placeholder: "author.company" },
  {
    key: "companyWebsite",
    label: "Company website/domain",
    placeholder: "company.website",
  },
  {
    key: "companyLinkedInUrl",
    label: "Company LinkedIn URL",
    placeholder: "company.linkedinUrl",
  },
  {
    key: "workEmail",
    label: "Existing work email",
    placeholder: "contact.workEmail",
  },
  {
    key: "sourcePostUrl",
    label: "Source post URL",
    placeholder: "sourcePostUrl",
  },
  {
    key: "requirementContent",
    label: "Requirement content",
    placeholder: "content",
  },
];

function UsageProgressBar({
  title,
  bucket,
}: {
  title: string;
  bucket: UsageBucket;
}) {
  if (!bucket) {
    return (
      <p className="text-[11px] text-muted-foreground">
        {title}: usage unavailable
      </p>
    );
  }
  if (bucket.available === false) {
    return (
      <p className="text-[11px] text-muted-foreground">
        {title}: {bucket.reason || "Not available"}
      </p>
    );
  }
  const pct =
    bucket.usedPercent != null && Number.isFinite(bucket.usedPercent)
      ? Math.min(100, Math.max(0, bucket.usedPercent))
      : null;
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[11px]">
        <span>{title}</span>
        <span className="text-muted-foreground">
          {bucket.usedUsd != null && bucket.limitUsd != null
            ? `$${Number(bucket.usedUsd).toFixed(2)} / $${Number(bucket.limitUsd).toFixed(2)}`
            : bucket.infinite
              ? "No finite ceiling"
              : bucket.remainingUsd != null
                ? `$${Number(bucket.remainingUsd).toFixed(2)} remaining`
                : "—"}
        </span>
      </div>
      {pct != null ? (
        <div className="h-1.5 overflow-hidden rounded bg-muted">
          <div
            className="h-full bg-foreground/70"
            style={{ width: `${pct}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

export function DataEnrichmentFields({
  values,
  onChange,
  workspaceId,
}: Props) {
  const [fieldGroups, setFieldGroups] = useState<Record<string, FieldDef[]>>(
    {}
  );
  const [providerNotes, setProviderNotes] = useState<Record<string, string>>(
    {}
  );
  const [providerMeta, setProviderMeta] = useState<
    Record<
      string,
      { role?: string | null; pricingModel?: string | null; label?: string }
    >
  >({});
  const [opSupport, setOpSupport] = useState<{
    supported: boolean;
    reason?: string | null;
  } | null>(null);
  const [testNote, setTestNote] = useState("");
  const [usage, setUsage] = useState<UsageState | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [actorPricing, setActorPricing] = useState<string>("");

  const provider = String(values.dataProvider || "opsai_native");
  const operation = String(values.operation || "enrich_lead");
  const selected = new Set(
    Array.isArray(values.selectedFields)
      ? values.selectedFields.map(String)
      : []
  );
  const inputMap =
    values.inputMap && typeof values.inputMap === "object"
      ? (values.inputMap as Record<string, string>)
      : {};

  useEffect(() => {
    workflowCredentialsApi
      .getDataEnrichmentCatalog()
      .then((cat) => {
        const byProvider =
          (
            cat as {
              fieldsByProvider?: Record<string, Record<string, FieldDef[]>>;
            }
          ).fieldsByProvider?.[provider] || cat.fields || {};
        const groups: Record<string, FieldDef[]> = {};
        for (const [group, list] of Object.entries(byProvider)) {
          groups[group] = (list as FieldDef[]) || [];
        }
        setFieldGroups(groups);
        const notes: Record<string, string> = {};
        const meta: Record<
          string,
          { role?: string | null; pricingModel?: string | null; label?: string }
        > = {};
        let support: { supported: boolean; reason?: string | null } | null =
          null;
        for (const p of cat.providers || []) {
          notes[p.id] = p.note || "";
          meta[p.id] = {
            role: (p as { role?: string }).role,
            pricingModel: (p as { pricingModel?: string }).pricingModel,
            label: p.label,
          };
          if (p.id === provider) {
            const op = (p.operations || []).find((o) => o.id === operation);
            if (op) {
              support = {
                supported: op.supported !== false,
                reason: op.reason,
              };
            }
          }
        }
        setProviderNotes(notes);
        setProviderMeta(meta);
        setOpSupport(support);
        const actors = (
          cat as {
            apifyActors?: {
              profile?: { pricing?: { profileBasicUsd?: number; profileFullUsd?: number } };
              company?: { approxPerCompanyUsd?: number };
            };
          }
        ).apifyActors;
        if (actors?.profile?.pricing) {
          const basic = actors.profile.pricing.profileBasicUsd;
          const full = actors.profile.pricing.profileFullUsd;
          const company = actors.company?.approxPerCompanyUsd;
          setActorPricing(
            `Profile basic $${basic} · full $${full}${
              company != null
                ? ` · company ~$${company}/result (approx)`
                : ""
            }. Shared Apify monthly allowance with LinkedIn/Meta/X.`
          );
        }
      })
      .catch(() => {
        setFieldGroups({});
      });
  }, [provider, operation]);

  useEffect(() => {
    if (provider !== "apify" || !values.apifyCredentialId || !workspaceId) {
      setUsage(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setUsageLoading(true);
      workflowCredentialsApi
        .getLinkedInLeadDiscoveryUsage({
          provider: "apify",
          credentialId: String(values.apifyCredentialId || ""),
          workspaceId: workspaceId || "",
          refresh: false,
        })
        .then((res) => {
          if (cancelled) return;
          setUsage({
            available: Boolean(res.available),
            connected: res.connected,
            reason: res.reason,
            code: res.code,
            allowanceNote: res.allowanceNote,
            refreshedAt: res.refreshedAt,
            sharedAllowance: res.sharedAllowance,
            credentialInvalid: res.credentialInvalid,
            free: res.free || null,
            paid: (res.paid as UsageBucket) || null,
          });
        })
        .catch(() => {
          if (!cancelled) {
            setUsage({
              available: false,
              reason: "Usage status unavailable.",
              free: null,
              paid: null,
            });
          }
        })
        .finally(() => {
          if (!cancelled) setUsageLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [provider, values.apifyCredentialId, workspaceId]);

  const allFieldIds = useMemo(
    () => Object.values(fieldGroups).flat().map((f) => f.id),
    [fieldGroups]
  );

  const toggleField = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange({ selectedFields: [...next] });
  };

  const credentialType: WorkflowCredentialType | null =
    provider === "apollo"
      ? "apollo"
      : provider === "hunter"
        ? "hunter"
        : provider === "apify"
          ? "apify"
          : null;

  /** Single actionable status — avoid duplicating provider note + op reason. */
  const statusMessage = useMemo(() => {
    if (opSupport?.supported === false) {
      return opSupport.reason || "Not supported for the selected provider.";
    }
    return providerNotes[provider] || "";
  }, [opSupport, providerNotes, provider]);

  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-1">
        <Label>Operation</Label>
        <Select
          value={operation}
          onValueChange={(v) =>
            onChange({
              operation: v as WorkflowNodeData["operation"],
            })
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="enrich_lead">Enrich Lead</SelectItem>
            <SelectItem value="enrich_person">Enrich Person</SelectItem>
            <SelectItem value="enrich_company">Enrich Company</SelectItem>
            <SelectItem value="find_work_email">Find Work Email</SelectItem>
            <SelectItem value="verify_work_email">Verify Work Email</SelectItem>
            <SelectItem value="extract_requirement_details">
              Extract Requirement Details
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1">
        <Label>Provider</Label>
        <Select
          value={provider}
          onValueChange={(v) => onChange({ dataProvider: v })}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="opsai_native">
              OpsAi Native — default · free local
            </SelectItem>
            <SelectItem value="apify">
              Apify — primary external
            </SelectItem>
            <SelectItem value="apollo">
              Apollo.ai — optional premium
            </SelectItem>
            <SelectItem value="hunter">
              Hunter.io — optional email
            </SelectItem>
          </SelectContent>
        </Select>
        <p className="text-[11px] text-muted-foreground">
          Providers are never switched automatically. Paid lookups only run for
          the provider you select.
        </p>
        {providerMeta[provider]?.pricingModel ? (
          <p className="text-[10px] text-muted-foreground">
            Pricing model: {providerMeta[provider].pricingModel}
            {providerMeta[provider].role
              ? ` · role: ${providerMeta[provider].role}`
              : ""}
          </p>
        ) : null}
        {statusMessage ? (
          <p className="text-xs text-muted-foreground">{statusMessage}</p>
        ) : null}
      </div>

      {credentialType ? (
        <div className="space-y-2">
          <Label>Credential</Label>
          <CredentialPicker
            workspaceId={workspaceId}
            value={String(
              (values as Record<string, unknown>)[
                `${credentialType}CredentialId`
              ] || ""
            )}
            onChange={(id) =>
              onChange({
                [`${credentialType}CredentialId`]: id,
              } as WorkflowNodeData)
            }
            allowedTypes={[credentialType]}
          />
          {provider === "apollo" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={async () => {
                setTestNote("Testing…");
                try {
                  const res =
                    await workflowCredentialsApi.testDataEnrichmentApollo({
                      credentialId: String(values.apolloCredentialId || ""),
                      workspaceId: workspaceId || "",
                    });
                  setTestNote(
                    res.ok
                      ? "Apollo connection OK."
                      : res.message || "Apollo connection failed."
                  );
                } catch (err) {
                  setTestNote(
                    err instanceof Error ? err.message : "Apollo test failed."
                  );
                }
              }}
            >
              Test Apollo connection
            </Button>
          ) : null}
          {provider === "hunter" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={async () => {
                setTestNote("Testing…");
                try {
                  const res =
                    await workflowCredentialsApi.testDataEnrichmentHunter({
                      credentialId: String(values.hunterCredentialId || ""),
                      workspaceId: workspaceId || "",
                    });
                  setTestNote(
                    res.ok
                      ? "Hunter connection OK."
                      : res.message || "Hunter connection failed."
                  );
                } catch (err) {
                  setTestNote(
                    err instanceof Error ? err.message : "Hunter test failed."
                  );
                }
              }}
            >
              Test Hunter connection
            </Button>
          ) : null}
          {testNote ? (
            <p className="text-xs text-muted-foreground">{testNote}</p>
          ) : null}
        </div>
      ) : null}

      {provider === "apify" ? (
        <div className="space-y-2 rounded-md border border-border/60 p-2">
          <Label className="text-[11px]">Apify billing &amp; usage</Label>
          <p className="text-[11px] text-muted-foreground">
            Free/Paid share one Apify monthly allowance with LinkedIn, Meta and X
            Lead Discovery — not separate quotas. Free never auto-switches to
            Paid.
          </p>
          {actorPricing ? (
            <p className="text-[10px] text-muted-foreground">{actorPricing}</p>
          ) : null}
          <div>
            <Label className="text-[11px]">Billing mode</Label>
            <Select
              value={String(values.apifyBillingMode || "free")}
              onValueChange={(v) => onChange({ apifyBillingMode: v })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="free">Free</SelectItem>
                <SelectItem value="paid">Paid</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-[11px]">Profile depth</Label>
            <Select
              value={String(values.profileDepth || "basic")}
              onValueChange={(v) => onChange({ profileDepth: v })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="basic">Basic (default · lower cost)</SelectItem>
                <SelectItem value="full">Full (optional · may cost more)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-[11px]">Usage</Label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                disabled={usageLoading || !values.apifyCredentialId}
                onClick={() => {
                  setUsageLoading(true);
                  workflowCredentialsApi
                    .getLinkedInLeadDiscoveryUsage({
                      provider: "apify",
                      credentialId: String(values.apifyCredentialId || ""),
                      workspaceId: workspaceId || "",
                      refresh: true,
                    })
                    .then((res) =>
                      setUsage({
                        available: Boolean(res.available),
                        connected: res.connected,
                        reason: res.reason,
                        code: res.code,
                        allowanceNote: res.allowanceNote,
                        refreshedAt: res.refreshedAt,
                        sharedAllowance: res.sharedAllowance,
                        credentialInvalid: res.credentialInvalid,
                        free: res.free || null,
                        paid: (res.paid as UsageBucket) || null,
                      })
                    )
                    .catch(() =>
                      setUsage({
                        available: false,
                        reason: "Usage status unavailable.",
                        free: null,
                        paid: null,
                      })
                    )
                    .finally(() => setUsageLoading(false));
                }}
              >
                Refresh usage
              </Button>
            </div>
            {usageLoading ? (
              <p className="text-[11px] text-muted-foreground">Loading usage…</p>
            ) : (
              <>
                {usage?.credentialInvalid ? (
                  <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px]">
                    {usage.reason ||
                      "Apify connection is invalid. Edit or replace the API token."}
                  </p>
                ) : null}
                {usage?.reason && !usage.credentialInvalid ? (
                  <p className="text-[11px] text-muted-foreground">
                    {usage.reason}
                  </p>
                ) : null}
                <UsageProgressBar title="Free" bucket={usage?.free || null} />
                <UsageProgressBar title="Paid" bucket={usage?.paid || null} />
                {usage?.refreshedAt ? (
                  <p className="text-[10px] text-muted-foreground">
                    Last refreshed: {usage.refreshedAt}
                  </p>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label>Fields to enrich</Label>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onChange({ selectedFields: allFieldIds })}
            >
              Select All
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onChange({ selectedFields: [] })}
            >
              Clear All
            </Button>
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Selecting all fields does not guarantee all data will be returned —
          only fields supported by the selected provider may be filled.
        </p>
        {Object.entries(fieldGroups).map(([group, fields]) => (
          <div key={group} className="space-y-1">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {group}
            </div>
            <div className="grid gap-1">
              {fields.map((f) => (
                <label
                  key={f.id}
                  className="flex items-start gap-2 rounded border border-transparent px-1 py-0.5 hover:bg-muted/40"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={selected.has(f.id)}
                    onChange={() => toggleField(f.id)}
                    disabled={f.supported === false}
                  />
                  <span>
                    <span className="font-medium">{f.label}</span>
                    <span className="ml-1 text-xs text-muted-foreground">
                      {f.id}
                      {f.availabilityLabel
                        ? ` · ${f.availabilityLabel}`
                        : f.mayConsumeCredits
                          ? " · May consume credits"
                          : ""}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <Label>Identity field mapping</Label>
        <p className="text-xs text-muted-foreground">
          Map incoming item paths (use Item Field paths from upstream nodes or
          Sheets headers via expressions). Defaults match LinkedIn lead schema.
        </p>
        <div className="grid gap-2">
          {INPUT_KEYS.map((row) => (
            <div
              key={row.key}
              className="grid grid-cols-[140px_1fr] items-center gap-2"
            >
              <span className="text-xs text-muted-foreground">{row.label}</span>
              <Input
                value={inputMap[row.key] || ""}
                placeholder={row.placeholder}
                onChange={(e) =>
                  onChange({
                    inputMap: {
                      ...inputMap,
                      [row.key]: e.target.value,
                    },
                  })
                }
              />
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={values.enrichMissingOnly !== false}
            onChange={(e) => onChange({ enrichMissingOnly: e.target.checked })}
          />
          Enrich missing fields only
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={values.refreshExisting === true}
            onChange={(e) => onChange({ refreshExisting: e.target.checked })}
          />
          Refresh existing data (overwrite nonempty selected fields)
        </label>
        {provider === "apollo" ? (
          <>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={values.revealPersonalEmails === true}
                onChange={(e) =>
                  onChange({ revealPersonalEmails: e.target.checked })
                }
              />
              Reveal personal emails (off by default · uses Apollo credits)
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={values.revealPhoneNumber === true}
                onChange={(e) =>
                  onChange({ revealPhoneNumber: e.target.checked })
                }
              />
              Reveal phone numbers including mobile (off by default)
            </label>
          </>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <Label>Max leads / run</Label>
          <Input
            type="number"
            min={1}
            max={100}
            value={Number(values.maxLeads || 25)}
            onChange={(e) =>
              onChange({ maxLeads: Number(e.target.value) || 25 })
            }
          />
        </div>
        <div>
          <Label>Max external lookups</Label>
          <Input
            type="number"
            min={0}
            max={500}
            value={Number(values.maxExternalLookups || 50)}
            onChange={(e) =>
              onChange({ maxExternalLookups: Number(e.target.value) || 0 })
            }
          />
        </div>
        <div>
          <Label>Cache freshness (hours)</Label>
          <Input
            type="number"
            min={1}
            max={720}
            value={Number(values.cacheTtlHours || 168)}
            onChange={(e) =>
              onChange({ cacheTtlHours: Number(e.target.value) || 168 })
            }
          />
        </div>
      </div>
    </div>
  );
}
