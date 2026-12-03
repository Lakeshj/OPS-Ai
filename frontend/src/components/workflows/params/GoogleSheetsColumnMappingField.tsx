"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ParamDescriptor } from "@/modules/workflows/nodeContract";
import type { WorkflowNodeData, WorkflowNodeType } from "@/modules/workflows/types";
import type { FieldPreviewContext } from "./ParamFields";
import { ExpressionField } from "../ExpressionField";
import { ItemFieldSelector } from "../ItemFieldSelector";
import {
  applyFetchedHeaderSelections,
  buildFetchedHeaderReview,
  findDuplicateHeaders,
  mappingsFromHeaders,
  parseBulkHeaders,
  SHEETS_DATE_PATTERNS,
  type FetchedHeaderReviewRow,
  type SheetsColumnMapping,
  type SheetsMappingSource,
  type SheetsValueFormat,
} from "@/modules/workflows/googleSheetsColumnMapping";
import {
  extractSampleJson,
  getDeclaredItemFields,
  mergeItemFields,
  suggestFieldFromDescriptors,
} from "@/modules/workflows/itemFieldSchema";
import { workflowCredentialsApi } from "@/modules/workflows/api";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Download, Plus, RefreshCw, Trash2 } from "lucide-react";

type Props = {
  param: ParamDescriptor;
  values: WorkflowNodeData;
  onChange: (patch: WorkflowNodeData) => void;
  workspaceId?: string;
  previewContext?: FieldPreviewContext;
};

const asMappings = (raw: unknown): SheetsColumnMapping[] => {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((row) => row && typeof row === "object")
    .map((row) => {
      const r = row as Record<string, unknown>;
      const sourceRaw = String(r.source || "").toLowerCase();
      const source = (
        ["field", "expression", "static", "blank"].includes(sourceRaw)
          ? sourceRaw
          : r.path
            ? "field"
            : r.expression
              ? "expression"
              : r.staticValue != null
                ? "static"
                : "blank"
      ) as SheetsMappingSource;
      const valueFormatRaw = String(r.valueFormat || r.format || "original")
        .trim()
        .toLowerCase()
        .replace(/[-\s]+/g, "_");
      const valueFormat = (
        ["original", "date_only", "date_time"].includes(valueFormatRaw)
          ? valueFormatRaw
          : "original"
      ) as SheetsValueFormat;
      return {
        header: String(r.header || ""),
        source,
        path: String(r.path || ""),
        expression: String(r.expression || ""),
        staticValue: r.staticValue == null ? "" : String(r.staticValue),
        valueFormat,
        datePattern: String(r.datePattern || r.dateFormat || "YYYY-MM-DD"),
        timezone: String(r.timezone || r.timeZone || ""),
      };
    });
};

export function GoogleSheetsColumnMappingField({
  values,
  onChange,
  workspaceId,
  previewContext,
}: Props) {
  const mappings = asMappings(values.columnMappings);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [fetchingHeaders, setFetchingHeaders] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewMeta, setReviewMeta] = useState<{
    spreadsheetId: string;
    sheetName: string;
    headerRow: number;
    range: string;
  } | null>(null);
  const [reviewRows, setReviewRows] = useState<FetchedHeaderReviewRow[]>([]);
  const fetchRequestRef = useRef(0);

  const credentialId = String(values.credentialId || "").trim();
  const spreadsheetId = String(values.spreadsheetId || "").trim();
  const sheetName = String(values.sheetName || "").trim();
  const headerRowRaw = values.headerRow;
  const headerRow =
    headerRowRaw != null && Number.isFinite(Number(headerRowRaw))
      ? Math.max(1, Math.floor(Number(headerRowRaw)))
      : 1;
  const rangeHint = String(values.range || "A:ZZ").trim() || "A:ZZ";
  const canFetchHeaders = Boolean(
    workspaceId && credentialId && spreadsheetId && sheetName && !spreadsheetId.includes("{{") && !sheetName.includes("{{")
  );

  const upstream = useMemo(() => {
    const nodeId = previewContext?.nodeId;
    const def = previewContext?.definition;
    const upstreamId = def?.edges?.find((e) => e.target === nodeId)?.source;
    const upstreamNode = upstreamId
      ? def?.nodes?.find((n) => n.id === upstreamId)
      : null;
    const upstreamType = (upstreamNode?.type ||
      upstreamNode?.data?.nodeType) as WorkflowNodeType | undefined;
    const items =
      (upstreamId && previewContext?.stepItems?.[upstreamId]) ||
      previewContext?.inputItems ||
      null;
    return {
      upstreamId,
      upstreamType,
      sample: extractSampleJson(items),
    };
    // refreshKey forces re-read of stepItems after Refresh Fields
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewContext, refreshKey]);

  const fields = useMemo(() => {
    const declared = getDeclaredItemFields(upstream.upstreamType);
    const savedPaths = mappings
      .filter((m) => (m.source || "field") === "field")
      .map((m) => String(m.path || "").trim())
      .filter(Boolean);
    return mergeItemFields({
      declared,
      sample: upstream.sample,
      savedPaths,
    });
  }, [upstream.upstreamType, upstream.sample, mappings]);

  const headers = mappings.map((m) => m.header);
  const duplicates = findDuplicateHeaders(headers);
  const operation = String(values.operation || "");
  const needsMatchColumn =
    operation === "appendOrUpdateRows" || operation === "updateRows";
  const matchOptions = mappings
    .map((m) => String(m.header || "").trim())
    .filter(Boolean);
  const currentMatch = String(values.matchColumn || "").trim();
  const configuredHeaderCount = matchOptions.length;
  const blankHeaderCount = mappings.filter(
    (m) => !String(m.header || "").trim()
  ).length;

  const patch = (partial: Partial<WorkflowNodeData>) =>
    onChange({ ...values, ...partial });

  const setMappings = (next: SheetsColumnMapping[]) => {
    const nextHeaders = new Set(
      next.map((m) => String(m.header || "").trim()).filter(Boolean)
    );
    const nextPatch: Partial<WorkflowNodeData> = { columnMappings: next };
    if (
      needsMatchColumn &&
      currentMatch &&
      !nextHeaders.has(currentMatch) &&
      !next.some((m) => String(m.path || "").trim() === currentMatch)
    ) {
      nextPatch.matchColumn = "";
    }
    patch(nextPatch);
  };

  // Prefer LinkedIn Post URL / sourcePostUrl mapping as default match column.
  useEffect(() => {
    if (!needsMatchColumn || currentMatch || !matchOptions.length) return;
    const preferred =
      matchOptions.find((h) => /linkedin post url|source post/i.test(h)) ||
      mappings.find((m) => String(m.path || "").trim() === "sourcePostUrl")
        ?.header ||
      "";
    if (preferred) patch({ matchColumn: String(preferred).trim() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsMatchColumn, matchOptions.join("|"), currentMatch]);

  const updateRow = (index: number, partial: Partial<SheetsColumnMapping>) => {
    setMappings(
      mappings.map((row, i) => (i === index ? { ...row, ...partial } : row))
    );
  };

  const moveRow = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= mappings.length) return;
    const next = [...mappings];
    const [row] = next.splice(index, 1);
    next.splice(target, 0, row!);
    setMappings(next);
  };

  const applyBulk = () => {
    const parsed = parseBulkHeaders(bulkText);
    if (!parsed.length) return;
    const existingKeys = new Set(
      mappings.map((m) => String(m.header || "").trim().toLowerCase())
    );
    const additions = mappingsFromHeaders(
      parsed.filter((h) => !existingKeys.has(h.toLowerCase()))
    );
    setMappings([...mappings, ...additions]);
    setBulkText("");
    setBulkOpen(false);
  };

  const suggestAll = () => {
    const next = mappings.map((row) => {
      const header = String(row.header || "").trim();
      if (!header) return row;
      const source = row.source || (row.path ? "field" : "blank");
      if (source !== "field" && source !== "blank") return row;
      if (row.path && String(row.path).trim()) return row;
      const suggested = suggestFieldFromDescriptors(header, fields);
      if (!suggested) return row;
      return { ...row, source: "field" as const, path: suggested };
    });
    patch({ mappingMode: "automatic", columnMappings: next });
  };

  const fetchExistingHeaders = async () => {
    if (!canFetchHeaders || !workspaceId) {
      toast.error("Select a Google Sheets credential, spreadsheet, and tab first.");
      return;
    }
    const requestId = ++fetchRequestRef.current;
    const expected = {
      credentialId,
      spreadsheetId,
      sheetName,
      headerRow,
    };
    setFetchingHeaders(true);
    try {
      const result = await workflowCredentialsApi.fetchSheetHeaders({
        workspaceId,
        credentialId,
        spreadsheetId,
        sheetName,
        headerRow,
        range: rangeHint,
      });
      // Discard stale responses if the user changed sheet selection mid-request.
      if (requestId !== fetchRequestRef.current) return;
      if (
        String(values.credentialId || "").trim() !== expected.credentialId ||
        String(values.spreadsheetId || "").trim() !== expected.spreadsheetId ||
        String(values.sheetName || "").trim() !== expected.sheetName
      ) {
        toast.message("Sheet selection changed — discarded stale headers");
        return;
      }
      const rows = buildFetchedHeaderReview({
        headers: result.headers || [],
        existingMappings: mappings,
        suggest: (header) => suggestFieldFromDescriptors(header, fields),
      });
      if (!rows.some((r) => !r.empty)) {
        toast.error("Header row is empty — nothing to import");
        return;
      }
      setReviewMeta({
        spreadsheetId: result.spreadsheetId,
        sheetName: result.sheetName,
        headerRow: result.headerRow,
        range: result.range,
      });
      setReviewRows(rows);
      setReviewOpen(true);
    } catch (err) {
      if (requestId !== fetchRequestRef.current) return;
      const message =
        err instanceof Error ? err.message : "Failed to fetch sheet headers";
      toast.error(message);
    } finally {
      if (requestId === fetchRequestRef.current) setFetchingHeaders(false);
    }
  };

  const applyReviewSelection = () => {
    const selected = reviewRows.filter((r) => r.selected && !r.empty);
    if (selected.some((r) => r.duplicate)) {
      toast.error("Deselect duplicate headers before applying");
      return;
    }
    if (!selected.length) {
      toast.error("Select at least one header to apply");
      return;
    }
    const next = applyFetchedHeaderSelections(mappings, reviewRows);
    setMappings(next);
    setReviewOpen(false);
    setReviewRows([]);
    setReviewMeta(null);
    toast.success(
      `Added ${Math.max(0, next.length - mappings.length)} header mapping(s)`
    );
  };

  const reviewSelectable = reviewRows.filter((r) => !r.empty && !r.duplicate);
  const reviewSelectedCount = reviewSelectable.filter((r) => r.selected).length;

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-border/50 bg-muted/20 px-2 py-1.5 text-[10px] text-muted-foreground">
        Header mapping:{" "}
        <span className="text-foreground">{configuredHeaderCount}</span> configured
        {blankHeaderCount > 0 ? (
          <>
            {" · "}
            <span className="text-foreground">{blankHeaderCount}</span> blank
          </>
        ) : null}
        {duplicates.length > 0 ? (
          <>
            {" · "}
            <span className="text-destructive">duplicate headers</span>
          </>
        ) : null}
        . Matching uses sheet header names as written — avoid generic Column N
        labels. Refresh the sheet in Range/locator to validate live headers.
      </div>
      {needsMatchColumn ? (
        <div className="space-y-1.5 rounded-md border border-border/60 p-2">
          <Label className="text-xs">Matching column</Label>
          <p className="text-[10px] text-muted-foreground">
            Used to find existing rows. Prefer the header mapped from{" "}
            <code className="text-[10px]">sourcePostUrl</code> when available.
          </p>
          <Select
            value={currentMatch || undefined}
            onValueChange={(v) => patch({ matchColumn: v })}
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue placeholder="Select a column header…" />
            </SelectTrigger>
            <SelectContent>
              {matchOptions.map((h) => (
                <SelectItem key={h} value={h} className="text-xs">
                  {h}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!matchOptions.length ? (
            <p className="text-[10px] text-amber-700 dark:text-amber-400">
              Add column mappings first, then choose a matching column.
            </p>
          ) : null}
          {!currentMatch && matchOptions.length ? (
            <p className="text-[10px] text-amber-700 dark:text-amber-400">
              Matching column is required for this operation.
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Label className="text-xs">Columns & mapping</Label>
          <p className="text-[10px] text-muted-foreground">
            {mappings.length} column{mappings.length === 1 ? "" : "s"}
            {duplicates.length
              ? ` · duplicate header(s): ${duplicates.join(", ")}`
              : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 text-[10px]"
            onClick={() => void fetchExistingHeaders()}
            disabled={!canFetchHeaders || fetchingHeaders}
            title={
              canFetchHeaders
                ? "Read the header row only from the selected sheet"
                : "Select credential, spreadsheet, and tab first"
            }
          >
            <Download className="h-3 w-3" />
            {fetchingHeaders ? "Fetching…" : "Fetch Existing Headers"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-[10px]"
            onClick={() => setBulkOpen((v) => !v)}
          >
            Bulk paste headers
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 text-[10px]"
            onClick={() => setRefreshKey((k) => k + 1)}
            title="Refresh declared + runtime fields"
          >
            <RefreshCw className="h-3 w-3" />
            Refresh Fields
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-[10px]"
            onClick={suggestAll}
            disabled={!fields.length}
          >
            Suggest fields
          </Button>
        </div>
      </div>

      <Dialog
        open={reviewOpen}
        onOpenChange={(open) => {
          setReviewOpen(open);
          if (!open) {
            setReviewRows([]);
            setReviewMeta(null);
          }
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-hidden sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Review sheet headers</DialogTitle>
            <DialogDescription>
              Header row only — no lead rows were downloaded. Apply adds missing
              mapping rows; existing mappings stay unchanged.
            </DialogDescription>
          </DialogHeader>
          {reviewMeta ? (
            <div className="space-y-1 text-[11px] text-muted-foreground">
              <div>
                Spreadsheet:{" "}
                <span className="text-foreground">{reviewMeta.spreadsheetId}</span>
              </div>
              <div>
                Tab: <span className="text-foreground">{reviewMeta.sheetName}</span>
                {" · "}
                Header row:{" "}
                <span className="text-foreground">{reviewMeta.headerRow}</span>
                {" · "}
                Range: <span className="font-mono text-foreground">{reviewMeta.range}</span>
              </div>
              <div>
                Detected:{" "}
                <span className="text-foreground">
                  {reviewRows.filter((r) => !r.empty).length}
                </span>{" "}
                non-empty
                {" · "}
                Selected:{" "}
                <span className="text-foreground">{reviewSelectedCount}</span>
              </div>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[10px]"
              onClick={() =>
                setReviewRows((prev) =>
                  prev.map((r) =>
                    r.empty || r.duplicate ? r : { ...r, selected: true }
                  )
                )
              }
            >
              Select All
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[10px]"
              onClick={() =>
                setReviewRows((prev) =>
                  prev.map((r) => ({ ...r, selected: false }))
                )
              }
            >
              Deselect All
            </Button>
          </div>
          <div className="max-h-[42vh] space-y-1 overflow-y-auto rounded-md border border-border/60 p-1">
            {reviewRows.map((row, i) => (
              <div
                key={`review-${row.columnLetter}-${i}`}
                className={`flex items-start gap-2 rounded px-2 py-1.5 text-[11px] ${
                  row.duplicate
                    ? "bg-destructive/10"
                    : row.empty
                      ? "opacity-50"
                      : "hover:bg-muted/40"
                }`}
              >
                <Checkbox
                  checked={row.selected}
                  disabled={row.empty || row.duplicate}
                  onCheckedChange={(v) =>
                    setReviewRows((prev) =>
                      prev.map((r, idx) =>
                        idx === i ? { ...r, selected: v === true } : r
                      )
                    )
                  }
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-muted-foreground">
                      {row.columnLetter}
                    </span>
                    <span className="truncate font-medium text-foreground">
                      {row.empty ? "(empty)" : row.header}
                    </span>
                    {row.alreadyMapped ? (
                      <span className="rounded bg-muted px-1 text-[9px] text-muted-foreground">
                        already mapped
                      </span>
                    ) : null}
                    {row.duplicate ? (
                      <span className="rounded bg-destructive/20 px-1 text-[9px] text-destructive">
                        duplicate
                      </span>
                    ) : null}
                  </div>
                  <div className="text-muted-foreground">
                    {row.alreadyMapped ? (
                      <>
                        Current:{" "}
                        <span className="text-foreground">
                          {row.existingSource || "field"}
                          {row.existingPath ? ` → ${row.existingPath}` : ""}
                        </span>
                      </>
                    ) : row.suggestedPath ? (
                      <>
                        Suggested:{" "}
                        <span className="text-foreground">{row.suggestedPath}</span>
                      </>
                    ) : row.empty ? (
                      "Skipped empty header"
                    ) : (
                      "No clear field match — add manually after apply"
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setReviewOpen(false);
                setReviewRows([]);
                setReviewMeta(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={applyReviewSelection}
              disabled={reviewSelectedCount === 0}
            >
              Apply Selected Headers
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {bulkOpen ? (
        <div className="space-y-2 rounded-md border border-border/60 p-2">
          <Label className="text-[10px] text-muted-foreground">
            Paste headers separated by commas, newlines, or tabs
          </Label>
          <textarea
            className="min-h-[72px] w-full rounded-md border bg-background p-2 text-xs"
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={"Lead Name, Designation, Company Name\nWork Email"}
          />
          <Button
            type="button"
            size="sm"
            className="h-7 text-[10px]"
            onClick={applyBulk}
          >
            Add headers
          </Button>
        </div>
      ) : null}

      {headers.filter(Boolean).length > 0 ? (
        <p className="truncate text-[10px] text-muted-foreground" title={headers.filter(Boolean).join(" · ")}>
          Header preview ({headers.filter(Boolean).length}):{" "}
          {headers.filter(Boolean).join(" · ")}
        </p>
      ) : null}

      {!fields.length ? (
        <p className="text-[10px] text-muted-foreground">
          No upstream declared schema or execution sample yet. Connect an
          upstream node, or enter field paths manually. Declared LinkedIn fields
          appear before execution when LinkedIn Lead Discovery is connected.
        </p>
      ) : (
        <p className="text-[10px] text-muted-foreground">
          {fields.filter((f) => f.origin !== "runtime").length} declared
          {" · "}
          {fields.filter((f) => f.origin === "runtime" || f.origin === "both").length}{" "}
          runtime
          {upstream.upstreamType ? ` · from ${upstream.upstreamType}` : ""}
        </p>
      )}

      <div className="space-y-1.5">
        {mappings.map((row, index) => {
          const source = row.source || "field";
          return (
            <div
              key={`col-${index}`}
              className="rounded-md border border-border/60 px-1.5 py-1.5"
            >
              <div className="flex items-center gap-1">
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-7 w-6"
                    onClick={() => moveRow(index, -1)}
                    disabled={index === 0}
                    title="Move up"
                  >
                    <ArrowUp className="h-3 w-3" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-7 w-6"
                    onClick={() => moveRow(index, 1)}
                    disabled={index === mappings.length - 1}
                    title="Move down"
                  >
                    <ArrowDown className="h-3 w-3" />
                  </Button>
                </div>

                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <div className="min-w-0 basis-[65%]">
                    <Input
                      className="h-8 text-xs"
                      value={row.header}
                      placeholder="Sheet header"
                      title={row.header || "Sheet header"}
                      onChange={(e) =>
                        updateRow(index, { header: e.target.value })
                      }
                    />
                  </div>
                  <div className="min-w-0 basis-[35%]">
                    {source === "field" ? (
                      <ItemFieldSelector
                        value={row.path || ""}
                        fields={fields}
                        onChange={(path) =>
                          updateRow(index, { path, source: "field" })
                        }
                      />
                    ) : source === "expression" ? (
                      <ExpressionField
                        value={row.expression || ""}
                        onChange={(expression) =>
                          updateRow(index, {
                            expression,
                            source: "expression",
                          })
                        }
                        placeholder="{{…}}"
                        expressionContext={previewContext}
                      />
                    ) : source === "static" ? (
                      <Input
                        className="h-8 text-xs"
                        value={row.staticValue || ""}
                        title={row.staticValue || "Static value"}
                        onChange={(e) =>
                          updateRow(index, {
                            staticValue: e.target.value,
                            source: "static",
                          })
                        }
                        placeholder="Static value"
                      />
                    ) : (
                      <div className="flex h-8 items-center px-1 text-[10px] text-muted-foreground">
                        Leave blank
                      </div>
                    )}
                  </div>
                </div>

                <Select
                  value={source}
                  onValueChange={(v) =>
                    updateRow(index, { source: v as SheetsMappingSource })
                  }
                >
                  <SelectTrigger className="h-8 w-[7.25rem] shrink-0 text-[10px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="field">Item field</SelectItem>
                    <SelectItem value="expression">Expression</SelectItem>
                    <SelectItem value="static">Static</SelectItem>
                    <SelectItem value="blank">Blank</SelectItem>
                  </SelectContent>
                </Select>

                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 shrink-0"
                  onClick={() =>
                    setMappings(mappings.filter((_, i) => i !== index))
                  }
                  title="Remove column"
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1 pl-8">
                <Select
                  value={String(row.valueFormat || "original")}
                  onValueChange={(v) =>
                    updateRow(index, {
                      valueFormat: v as SheetsValueFormat,
                    })
                  }
                >
                  <SelectTrigger className="h-7 w-[7.5rem] text-[10px]">
                    <SelectValue placeholder="Format" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="original">Original value</SelectItem>
                    <SelectItem value="date_only">Date only</SelectItem>
                    <SelectItem value="date_time">Date and time</SelectItem>
                  </SelectContent>
                </Select>
                {String(row.valueFormat || "original") !== "original" ? (
                  <>
                    <Select
                      value={String(row.datePattern || "YYYY-MM-DD")}
                      onValueChange={(v) =>
                        updateRow(index, { datePattern: v })
                      }
                    >
                      <SelectTrigger className="h-7 w-[8.5rem] text-[10px]">
                        <SelectValue placeholder="Date format" />
                      </SelectTrigger>
                      <SelectContent>
                        {SHEETS_DATE_PATTERNS.map((p) => (
                          <SelectItem key={p} value={p}>
                            {p}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      className="h-7 w-[9.5rem] text-[10px]"
                      value={row.timezone || ""}
                      placeholder="Timezone (workflow)"
                      title="IANA timezone; blank uses workflow timezone"
                      onChange={(e) =>
                        updateRow(index, { timezone: e.target.value })
                      }
                    />
                  </>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8 gap-1 text-xs"
        onClick={() =>
          setMappings([
            ...mappings,
            {
              header: "",
              source: "blank",
              path: "",
              expression: "",
              staticValue: "",
            },
          ])
        }
      >
        <Plus className="h-3 w-3" />
        Add column
      </Button>

      <div className="space-y-2 rounded-md border border-dashed border-border/60 p-2">
        <label className="flex items-center gap-2 text-[11px]">
          <input
            type="checkbox"
            checked={values.autoCreateHeaders !== false}
            onChange={(e) => patch({ autoCreateHeaders: e.target.checked })}
          />
          Automatically create headers if missing
        </label>
        <label className="flex items-center gap-2 text-[11px]">
          <input
            type="checkbox"
            checked={values.addMissingColumns === true}
            onChange={(e) => patch({ addMissingColumns: e.target.checked })}
          />
          Add missing columns automatically
        </label>
        <label className="flex items-center gap-2 text-[11px]">
          <input
            type="checkbox"
            checked={values.overwriteEmptyOnUpdate === true}
            onChange={(e) =>
              patch({ overwriteEmptyOnUpdate: e.target.checked })
            }
          />
          On update, overwrite existing cells with empty values
        </label>
      </div>
    </div>
  );
}
