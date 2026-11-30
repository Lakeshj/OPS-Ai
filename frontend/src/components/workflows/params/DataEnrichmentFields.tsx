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

export function DataEnrichmentFields({
  values,
  onChange,
  workspaceId,
}: Props) {
  const [catalogNote, setCatalogNote] = useState("");
  const [fieldGroups, setFieldGroups] = useState<Record<string, FieldDef[]>>({});
  const [providerNotes, setProviderNotes] = useState<Record<string, string>>({});
  const [opSupport, setOpSupport] = useState<
    Record<string, { supported: boolean; reason?: string | null }>
  >({});
  const [testNote, setTestNote] = useState("");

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
        const groups: Record<string, FieldDef[]> = {};
        const fields = cat.fields || {};
        for (const [group, list] of Object.entries(fields)) {
          groups[group] = (list as FieldDef[]) || [];
        }
        setFieldGroups(groups);
        const notes: Record<string, string> = {};
        const support: Record<
          string,
          { supported: boolean; reason?: string | null }
        > = {};
        for (const p of cat.providers || []) {
          notes[p.id] = p.note || "";
          const op = (p.operations || []).find((o) => o.id === operation);
          if (p.id === provider && op) {
            support[operation] = {
              supported: op.supported !== false,
              reason: op.reason,
            };
          }
        }
        setProviderNotes(notes);
        setOpSupport(support);
        setCatalogNote(
          (cat.notes || []).slice(0, 2).join(" ")
        );
      })
      .catch(() => {
        setCatalogNote("Catalog unavailable.");
      });
  }, [provider, operation]);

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
        {opSupport[operation]?.supported === false ? (
          <p className="text-xs text-amber-700">
            {opSupport[operation]?.reason ||
              "Not supported for the selected provider."}
          </p>
        ) : null}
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
            <SelectItem value="opsai_native">OpsAi Native</SelectItem>
            <SelectItem value="apollo">Apollo.ai</SelectItem>
            <SelectItem value="apify">Apify (gated)</SelectItem>
            <SelectItem value="hunter">Hunter.io (gated)</SelectItem>
          </SelectContent>
        </Select>
        {providerNotes[provider] ? (
          <p className="text-xs text-muted-foreground">{providerNotes[provider]}</p>
        ) : null}
      </div>

      {credentialType ? (
        <div className="space-y-2">
          <Label>Credential</Label>
          <CredentialPicker
            workspaceId={workspaceId}
            value={String(
              (values as Record<string, unknown>)[`${credentialType}CredentialId`] ||
                ""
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
                  const res = await workflowCredentialsApi.testDataEnrichmentApollo({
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
                  />
                  <span>
                    <span className="font-medium">{f.label}</span>
                    <span className="ml-1 text-xs text-muted-foreground">
                      {f.id}
                      {f.mayConsumeCredits ? " · may use credits" : ""}
                      {f.estimated ? " · estimated when from Apollo" : ""}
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
            <div key={row.key} className="grid grid-cols-[140px_1fr] items-center gap-2">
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
            onChange={(e) => onChange({ maxLeads: Number(e.target.value) || 25 })}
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

      {catalogNote ? (
        <p className="text-xs text-muted-foreground">{catalogNote}</p>
      ) : null}
    </div>
  );
}
