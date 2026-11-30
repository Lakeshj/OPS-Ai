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
import type { FieldPreviewContext } from "./ParamFields";
import { extractSampleJson } from "@/modules/workflows/itemFieldSchema";
import { DATA_ENRICHMENT_SHEETS_COMPAT_PATHS } from "@/modules/workflows/dataEnrichmentItemFields";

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
  previewContext?: FieldPreviewContext;
};

const DISCOVERY_TYPES = new Set([
  "linkedinLeadDiscovery",
  "metaLeadDiscovery",
  "xLeadDiscovery",
]);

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

const ALIASES: Record<string, string[]> = {
  fullName: ["author.name", "Lead Name", "Author Name", "Full Name", "Name"],
  linkedinProfileUrl: [
    "author.profileUrl",
    "LinkedIn Profile URL",
    "Profile URL",
  ],
  companyName: ["author.company", "Company Name", "Company"],
  companyWebsite: ["company.website", "Company Website", "Website", "Domain"],
  companyLinkedInUrl: ["company.linkedinUrl", "Company LinkedIn URL"],
  workEmail: ["contact.workEmail", "Work Email", "Email"],
  sourcePostUrl: ["sourcePostUrl", "LinkedIn Post URL", "Post URL"],
  requirementContent: ["content", "Content", "Post Content"],
};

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

const findAliasInSample = (sample: Record<string, unknown> | null, aliases: string[]) => {
  if (!sample) return null;
  const flatKeys = Object.keys(sample);
  for (const alias of aliases) {
    if (alias.includes(".")) {
      const [a, b] = alias.split(".");
      const nested = sample[a];
      if (
        nested &&
        typeof nested === "object" &&
        !Array.isArray(nested) &&
        (nested as Record<string, unknown>)[b] != null
      ) {
        return alias;
      }
    } else if (sample[alias] != null) {
      return alias;
    }
  }
  const norm = (s: string) => s.trim().toLowerCase().replace(/[_\s]+/g, " ");
  const byNorm = new Map(flatKeys.map((k) => [norm(k), k]));
  for (const alias of aliases) {
    const hit = byNorm.get(norm(alias));
    if (hit) return hit;
  }
  return null;
};

export function DataEnrichmentFields({
  values,
  onChange,
  workspaceId,
  previewContext,
}: Props) {
  const [fieldGroups, setFieldGroups] = useState<Record<string, FieldDef[]>>(
    {}
  );
  const [providerNotes, setProviderNotes] = useState<Record<string, string>>(
    {}
  );
  const [opSupport, setOpSupport] = useState<{
    supported: boolean;
    reason?: string | null;
  } | null>(null);
  const [testNote, setTestNote] = useState("");
  const [usage, setUsage] = useState<UsageState | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [credNameById, setCredNameById] = useState<Record<string, string>>({});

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

  const upstreamApify = useMemo(() => {
    const nodeId = previewContext?.nodeId;
    const def = previewContext?.definition;
    if (!nodeId || !def) return null;
    const edges = def.edges || [];
    const nodes = def.nodes || [];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const compatible: Array<{
      nodeId: string;
      label: string;
      credentialId: string;
      billingMode: string;
      nodeType: string;
    }> = [];
    const seen = new Set<string>();
    const visit = (sourceId: string, depth: number) => {
      if (!sourceId || seen.has(sourceId) || depth > 6) return;
      seen.add(sourceId);
      const node = byId.get(sourceId);
      if (!node) return;
      const t = String(node.type || node.data?.nodeType || "");
      const data = node.data || {};
      if (
        DISCOVERY_TYPES.has(t) &&
        String(data.dataProvider || "") === "apify" &&
        String(data.apifyCredentialId || "").trim()
      ) {
        compatible.push({
          nodeId: node.id,
          label: String(data.label || t),
          credentialId: String(data.apifyCredentialId),
          billingMode:
            String(data.apifyBillingMode || "free").toLowerCase() === "paid"
              ? "paid"
              : "free",
          nodeType: t,
        });
        return;
      }
      for (const e of edges.filter((edge) => edge.target === sourceId)) {
        visit(e.source, depth + 1);
      }
    };
    for (const e of edges.filter((edge) => edge.target === nodeId)) {
      visit(e.source, 0);
    }
    const unique = [];
    const keys = new Set<string>();
    for (const c of compatible) {
      const key = `${c.credentialId}|${c.billingMode}`;
      if (keys.has(key)) continue;
      keys.add(key);
      unique.push(c);
    }
    return {
      compatible: unique,
      unambiguous: unique.length === 1 ? unique[0] : null,
    };
  }, [previewContext]);

  const connectionMode = useMemo(() => {
    const raw = String(values.apifyConnectionMode || "").trim().toLowerCase();
    if (raw === "inherit" || raw === "independent") return raw;
    return upstreamApify?.unambiguous ? "inherit" : "independent";
  }, [values.apifyConnectionMode, upstreamApify]);

  const inherited = useMemo(() => {
    if (connectionMode !== "inherit") return null;
    const preferred = String(values.apifyInheritFromNodeId || "");
    return (
      upstreamApify?.compatible.find((c) => c.nodeId === preferred) ||
      upstreamApify?.unambiguous ||
      null
    );
  }, [connectionMode, values.apifyInheritFromNodeId, upstreamApify]);

  const effectiveApifyCredentialId =
    connectionMode === "inherit" && inherited
      ? inherited.credentialId
      : String(values.apifyCredentialId || "");

  const upstreamSample = useMemo(() => {
    const nodeId = previewContext?.nodeId;
    const def = previewContext?.definition;
    const upstreamId = def?.edges?.find((e) => e.target === nodeId)?.source;
    const items =
      (upstreamId && previewContext?.stepItems?.[upstreamId]) ||
      previewContext?.inputItems ||
      null;
    return extractSampleJson(items) as Record<string, unknown> | null;
  }, [previewContext]);

  // Auto-detect identity map once when empty keys and sample available; preserve saved.
  useEffect(() => {
    if (!upstreamSample) return;
    const next = { ...inputMap };
    let changed = false;
    for (const row of INPUT_KEYS) {
      const current = String(next[row.key] || "").trim();
      if (current) continue;
      const detected = findAliasInSample(upstreamSample, ALIASES[row.key] || []);
      if (detected) {
        next[row.key] = detected;
        changed = true;
      } else if (!current && row.placeholder) {
        next[row.key] = row.placeholder;
        changed = true;
      }
    }
    if (changed) onChange({ inputMap: next });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [upstreamSample]);

  useEffect(() => {
    if (!workspaceId) return;
    workflowCredentialsApi
      .list(workspaceId)
      .then((list) => {
        const map: Record<string, string> = {};
        for (const c of list || []) {
          if (c?.id) map[c.id] = String(c.name || c.id);
        }
        setCredNameById(map);
      })
      .catch(() => undefined);
  }, [workspaceId]);

  useEffect(() => {
    workflowCredentialsApi
      .getDataEnrichmentCatalog()
      .then((cat) => {
        const byProvider =
          (
            cat as {
              fieldsByProvider?: Record<string, Record<string, FieldDef[]>>;
            }
          ).fieldsByProvider?.[provider] ||
          cat.fields ||
          {};
        const groups: Record<string, FieldDef[]> = {};
        for (const [group, list] of Object.entries(byProvider)) {
          groups[group] = (list as FieldDef[]) || [];
        }
        setFieldGroups(groups);
        const notes: Record<string, string> = {};
        let support: { supported: boolean; reason?: string | null } | null =
          null;
        for (const p of cat.providers || []) {
          notes[p.id] = p.note || "";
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
        setOpSupport(support);
      })
      .catch(() => setFieldGroups({}));
  }, [provider, operation]);

  useEffect(() => {
    if (provider !== "apify" || !effectiveApifyCredentialId || !workspaceId) {
      setUsage(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setUsageLoading(true);
      workflowCredentialsApi
        .getLinkedInLeadDiscoveryUsage({
          provider: "apify",
          credentialId: effectiveApifyCredentialId,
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
  }, [provider, effectiveApifyCredentialId, workspaceId]);

  // Default connection mode when unambiguous upstream appears.
  useEffect(() => {
    if (values.apifyConnectionMode) return;
    if (provider !== "apify") return;
    if (upstreamApify?.unambiguous) {
      onChange({
        apifyConnectionMode: "inherit",
        apifyInheritFromNodeId: upstreamApify.unambiguous.nodeId,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, upstreamApify?.unambiguous?.nodeId]);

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

  const statusMessage = useMemo(() => {
    if (opSupport?.supported === false) {
      return opSupport.reason || "Not supported for the selected provider.";
    }
    return providerNotes[provider] || "";
  }, [opSupport, providerNotes, provider]);

  const inputCount =
    previewContext?.inputItems?.length ??
    (previewContext?.nodeId &&
      previewContext?.stepItems?.[
        previewContext.definition?.edges?.find(
          (e) => e.target === previewContext.nodeId
        )?.source || ""
      ]?.length) ??
    null;

  return (
    <div className="space-y-4 text-sm">
      {inputCount === 0 ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px]">
          No Input Data from upstream yet. Run the upstream node or pin sample
          items before expecting enrichment output.
        </p>
      ) : inputCount != null ? (
        <p className="text-[11px] text-muted-foreground">
          Upstream sample input count: {inputCount}. Every incoming lead is
          preserved in output (enriched, skipped, unmatched, or failed).
        </p>
      ) : null}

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
            <SelectItem value="apify">Apify — primary external</SelectItem>
            <SelectItem value="apollo">Apollo.ai — optional premium</SelectItem>
            <SelectItem value="hunter">Hunter.io — optional email</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-[11px] text-muted-foreground">
          Providers are never switched automatically.
        </p>
        {statusMessage ? (
          <p className="text-xs text-muted-foreground">{statusMessage}</p>
        ) : null}
      </div>

      {provider === "apify" ? (
        <div className="space-y-2 rounded-md border border-border/60 p-2">
          <Label className="text-[11px]">Apify connection</Label>
          <Select
            value={connectionMode}
            onValueChange={(v) =>
              onChange({
                apifyConnectionMode: v,
                ...(v === "inherit" && upstreamApify?.unambiguous
                  ? {
                      apifyInheritFromNodeId:
                        upstreamApify.unambiguous.nodeId,
                    }
                  : {}),
              })
            }
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem
                value="inherit"
                disabled={!upstreamApify?.compatible.length}
              >
                Inherit from connected discovery node
              </SelectItem>
              <SelectItem value="independent">Configure independently</SelectItem>
            </SelectContent>
          </Select>
          {connectionMode === "inherit" && inherited ? (
            <div className="space-y-1 text-[11px] text-muted-foreground">
              <p>
                Source: {inherited.label}{" "}
                <code className="text-[10px]">({inherited.nodeType})</code>
              </p>
              <p>
                Credential:{" "}
                {credNameById[inherited.credentialId] ||
                  `${inherited.credentialId.slice(0, 8)}…`}
              </p>
              <p>Billing mode: {inherited.billingMode}</p>
              <p>
                Shared account allowance with LinkedIn / Meta / X discovery —
                not a separate quota.
              </p>
            </div>
          ) : null}
          {connectionMode === "independent" ? (
            <div className="space-y-2">
              {workspaceId ? (
                <CredentialPicker
                  workspaceId={workspaceId}
                  value={String(values.apifyCredentialId || "")}
                  onChange={(id) => onChange({ apifyCredentialId: id })}
                  allowedTypes={["apify"]}
                />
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
            </div>
          ) : null}
          {!upstreamApify?.compatible.length && connectionMode === "inherit" ? (
            <p className="text-[11px] text-amber-700">
              No compatible upstream Apify discovery node found. Use independent
              configuration.
            </p>
          ) : null}
        </div>
      ) : null}

      {credentialType && provider !== "apify" ? (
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
          Selecting all fields does not guarantee all data will be returned.
          Sheets-compat paths: {DATA_ENRICHMENT_SHEETS_COMPAT_PATHS.length}.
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
                      {f.availabilityLabel ? ` · ${f.availabilityLabel}` : ""}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <Label>Enrichment behaviour</Label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="enrichBehaviour"
            checked={values.refreshExisting !== true}
            onChange={() =>
              onChange({ enrichMissingOnly: true, refreshExisting: false })
            }
          />
          Enrich missing fields only (default)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="enrichBehaviour"
            checked={values.refreshExisting === true}
            onChange={() =>
              onChange({ enrichMissingOnly: false, refreshExisting: true })
            }
          />
          Refresh existing data (overwrite selected nonempty fields)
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

      <div className="rounded-md border border-border/60">
        <button
          type="button"
          className="flex w-full items-center justify-between px-2 py-1.5 text-left text-[11px] font-medium"
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          <span>Advanced settings</span>
          <span className="text-muted-foreground">
            {advancedOpen ? "Hide" : "Show"}
          </span>
        </button>
        {advancedOpen ? (
          <div className="space-y-3 border-t border-border/60 p-2">
            <div className="space-y-2">
              <Label>Identity field mapping</Label>
              <p className="text-[11px] text-muted-foreground">
                Auto-detected from upstream LinkedIn schema or Google Sheets
                headers. Nested paths and flat header names are both supported.
                Saved mappings are preserved.
              </p>
              <div className="grid gap-2">
                {INPUT_KEYS.map((row) => (
                  <div
                    key={row.key}
                    className="grid grid-cols-[140px_1fr] items-center gap-2"
                  >
                    <span className="text-xs text-muted-foreground">
                      {row.label}
                    </span>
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

            {provider === "apify" ? (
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
                    <SelectItem value="basic">
                      Basic (default · lower cost)
                    </SelectItem>
                    <SelectItem value="full">
                      Full (optional · may cost more)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}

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
                    onChange({
                      maxExternalLookups: Number(e.target.value) || 0,
                    })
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

            {provider === "apify" ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-[11px]">
                    Shared Apify usage (account-level)
                  </Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px]"
                    disabled={usageLoading || !effectiveApifyCredentialId}
                    onClick={() => {
                      setUsageLoading(true);
                      workflowCredentialsApi
                        .getLinkedInLeadDiscoveryUsage({
                          provider: "apify",
                          credentialId: effectiveApifyCredentialId,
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
                  <p className="text-[11px] text-muted-foreground">
                    Loading usage…
                  </p>
                ) : (
                  <>
                    {usage?.reason && !usage.credentialInvalid ? (
                      <p className="text-[11px] text-muted-foreground">
                        {usage.reason}
                      </p>
                    ) : null}
                    <UsageProgressBar title="Free" bucket={usage?.free || null} />
                    <UsageProgressBar title="Paid" bucket={usage?.paid || null} />
                  </>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
