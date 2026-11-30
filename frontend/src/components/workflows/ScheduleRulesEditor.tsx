"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ScheduleIntervalField, ScheduleRule } from "@/modules/workflows/types";
import { workflowsApi } from "@/modules/workflows/api";
import { CalendarIcon, Plus, Trash2 } from "lucide-react";
import { TimezonePicker } from "./TimezonePicker";

type FriendlyType =
  | "once"
  | "daily"
  | "weekly"
  | "monthly"
  | "minutes"
  | "hours"
  | "days"
  | "seconds"
  | "cron";

const FRIENDLY_OPTIONS: { value: FriendlyType; label: string; advanced?: boolean }[] = [
  { value: "once", label: "Run once" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "minutes", label: "Every X minutes" },
  { value: "hours", label: "Every X hours" },
  { value: "cron", label: "Custom cron (Advanced)", advanced: true },
];

const WEEKDAYS = [
  { value: 0, label: "Sun" },
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
];

const pad2 = (n: number) => String(n).padStart(2, "0");

const ruleInterval = (rule: ScheduleRule): ScheduleIntervalField =>
  rule.triggerInterval || rule.field || "days";

const ruleEvery = (rule: ScheduleRule): number =>
  rule.every ??
  rule.secondsInterval ??
  rule.minutesInterval ??
  rule.hoursInterval ??
  rule.daysInterval ??
  rule.weeksInterval ??
  rule.monthsInterval ??
  1;

const friendlyTypeOf = (rule: ScheduleRule): FriendlyType => {
  const interval = ruleInterval(rule);
  if (interval === "once") return "once";
  if (interval === "cron") return "cron";
  if (interval === "minutes") return "minutes";
  if (interval === "hours") return "hours";
  if (interval === "seconds") return "seconds";
  if (interval === "days" && (rule.daysInterval ?? 1) === 1) return "daily";
  if (interval === "days") return "days";
  if (interval === "weeks") return "weekly";
  if (interval === "months") return "monthly";
  return "daily";
};

const tomorrowLocalIso = (hour = 9, minute = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(hour, minute, 0, 0);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(hour)}:${pad2(minute)}:00`;
};

const defaultRule = (): ScheduleRule => ({
  triggerInterval: "days",
  field: "days",
  daysInterval: 1,
  triggerAtHour: 9,
  triggerAtMinute: 0,
});

const patchForFriendly = (
  current: ScheduleRule,
  next: FriendlyType
): Partial<ScheduleRule> => {
  if (next === "once") {
    return {
      triggerInterval: "once",
      field: "once",
      runAt: current.runAt || tomorrowLocalIso(current.triggerAtHour ?? 9, current.triggerAtMinute ?? 0),
    };
  }
  if (next === "daily") {
    return {
      triggerInterval: "days",
      field: "days",
      daysInterval: 1,
      triggerAtHour: current.triggerAtHour ?? 9,
      triggerAtMinute: current.triggerAtMinute ?? 0,
    };
  }
  if (next === "weekly") {
    return {
      triggerInterval: "weeks",
      field: "weeks",
      weeksInterval: 1,
      triggerAtDay: current.triggerAtDay?.length ? current.triggerAtDay : [1],
      triggerAtHour: current.triggerAtHour ?? 9,
      triggerAtMinute: current.triggerAtMinute ?? 0,
    };
  }
  if (next === "monthly") {
    return {
      triggerInterval: "months",
      field: "months",
      monthsInterval: 1,
      triggerAtDayOfMonth: current.triggerAtDayOfMonth ?? 1,
      triggerAtHour: current.triggerAtHour ?? 9,
      triggerAtMinute: current.triggerAtMinute ?? 0,
    };
  }
  if (next === "minutes") {
    return {
      triggerInterval: "minutes",
      field: "minutes",
      minutesInterval: current.minutesInterval ?? 15,
      every: current.minutesInterval ?? 15,
    };
  }
  if (next === "hours") {
    return {
      triggerInterval: "hours",
      field: "hours",
      hoursInterval: current.hoursInterval ?? 1,
      triggerAtMinute: current.triggerAtMinute ?? 0,
      every: current.hoursInterval ?? 1,
    };
  }
  if (next === "days") {
    return {
      triggerInterval: "days",
      field: "days",
      daysInterval: Math.max(2, current.daysInterval ?? 2),
      triggerAtHour: current.triggerAtHour ?? 9,
      triggerAtMinute: current.triggerAtMinute ?? 0,
    };
  }
  if (next === "seconds") {
    return {
      triggerInterval: "seconds",
      field: "seconds",
      secondsInterval: current.secondsInterval ?? 30,
    };
  }
  return {
    triggerInterval: "cron",
    field: "cron",
    cronExpression: current.cronExpression || current.expression || "0 9 * * 1-5",
    expression: current.cronExpression || current.expression || "0 9 * * 1-5",
  };
};

const parseRunAt = (runAt?: string) => {
  const raw = String(runAt || "");
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return { date: undefined as Date | undefined, time: "09:00" };
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return { date, time: `${m[4]}:${m[5]}` };
};

const combineRunAt = (date: Date | undefined, time: string) => {
  const d = date || new Date();
  const [hh, mm] = time.split(":");
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(Number(hh) || 0)}:${pad2(Number(mm) || 0)}:00`;
};

const isRunAtPast = (runAt: string | undefined, timezone: string) => {
  if (!runAt) return false;
  try {
    const asUtc = new Date(runAt);
    if (Number.isNaN(asUtc.getTime())) {
      const local = new Date(runAt);
      return local.getTime() <= Date.now();
    }
    const localeNow = new Date().toLocaleString("en-US", { timeZone: timezone });
    const nowInZone = new Date(localeNow);
    const runLocal = new Date(
      `${runAt.replace("T", " ").slice(0, 16)}`
    );
    return runLocal.getTime() <= nowInZone.getTime();
  } catch {
    return false;
  }
};

type NextRunRow = {
  iso: string;
  label: string;
  weekday?: string;
  date?: string;
  time?: string;
  timezone?: string;
};

type Props = {
  rules: ScheduleRule[];
  timezone: string;
  legacyCron?: string;
  workflowId?: string;
  nodeId?: string;
  workflowStatus?: string;
  onChange: (rules: ScheduleRule[]) => void;
  onTimezoneChange: (tz: string) => void;
};

export function ScheduleRulesEditor({
  rules,
  timezone,
  legacyCron,
  workflowId,
  nodeId,
  workflowStatus,
  onChange,
  onTimezoneChange,
}: Props) {
  const [previewRows, setPreviewRows] = useState<NextRunRow[]>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [cronHints, setCronHints] = useState<string[]>([]);

  const effectiveRules = useMemo(
    () =>
      rules.length > 0
        ? rules
        : legacyCron
          ? [{ field: "cron" as const, triggerInterval: "cron" as const, expression: legacyCron, cronExpression: legacyCron }]
          : [defaultRule()],
    [rules, legacyCron]
  );

  const rulesKey = useMemo(() => JSON.stringify(effectiveRules), [effectiveRules]);
  const selectOptions = useMemo(() => {
    const extra: { value: FriendlyType; label: string }[] = [];
    if (effectiveRules.some((r) => friendlyTypeOf(r) === "seconds")) {
      extra.push({ value: "seconds", label: "Seconds (existing)" });
    }
    if (effectiveRules.some((r) => friendlyTypeOf(r) === "days")) {
      extra.push({ value: "days", label: "Every N days (existing)" });
    }
    return [...FRIENDLY_OPTIONS, ...extra];
  }, [effectiveRules]);

  useEffect(() => {
    if (!workflowId || !nodeId) {
      setPreviewRows([]);
      setPreviewError(null);
      return;
    }
    const timer = setTimeout(() => {
      workflowsApi
        .previewScheduleOccurrences(workflowId, nodeId, {
          scheduleRules: effectiveRules,
          timezone,
          count: 5,
        })
        .then((res) => {
          const rows =
            res.nextRuns && res.nextRuns.length > 0
              ? res.nextRuns
              : res.previews.flatMap((p) => p.occurrences);
          setPreviewRows(rows.slice(0, 5));
          setCronHints(
            res.previews
              .filter((p) => p.description)
              .map((p) => String(p.description))
          );
          setPreviewError(null);
        })
        .catch((err) => {
          setPreviewRows([]);
          setPreviewError(
            err instanceof Error ? err.message : "Could not preview schedule"
          );
        });
    }, 400);
    return () => clearTimeout(timer);
  }, [workflowId, nodeId, timezone, rulesKey, effectiveRules]);

  const updateRule = (index: number, patch: Partial<ScheduleRule>) => {
    const next = effectiveRules.map((r, i) =>
      i === index ? { ...r, ...patch } : r
    );
    onChange(next);
  };

  const toggleWeekday = (index: number, day: number) => {
    const rule = effectiveRules[index];
    const days = new Set(rule.triggerAtDay || []);
    if (days.has(day)) days.delete(day);
    else days.add(day);
    updateRule(index, { triggerAtDay: [...days].sort() });
  };

  const setEvery = (index: number, n: number) => {
    const interval = ruleInterval(effectiveRules[index]);
    const value = Math.max(1, n);
    const patch: Partial<ScheduleRule> = { every: value };
    if (interval === "seconds") patch.secondsInterval = value;
    else if (interval === "minutes") patch.minutesInterval = Math.min(1440, value);
    else if (interval === "hours") patch.hoursInterval = Math.min(168, value);
    else if (interval === "days") patch.daysInterval = value;
    else if (interval === "weeks") patch.weeksInterval = value;
    else if (interval === "months") patch.monthsInterval = value;
    updateRule(index, patch);
  };

  return (
    <div className="space-y-3">
      <TimezonePicker value={timezone || "UTC"} onChange={onTimezoneChange} />

      {workflowStatus === "draft" && (
        <p className="text-[11px] text-muted-foreground">
          Draft — this schedule will not run until the workflow is published.
        </p>
      )}
      {workflowStatus === "active" && (
        <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
          Published — the scheduler will fire these rules automatically.
        </p>
      )}

      {effectiveRules.map((rule, index) => {
        const kind = friendlyTypeOf(rule);
        const runAtParsed = parseRunAt(rule.runAt);
        const oncePast = kind === "once" && isRunAtPast(rule.runAt, timezone);
        return (
          <div key={rule.id || index} className="space-y-2 rounded border p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium">Rule {index + 1}</span>
              {effectiveRules.length > 1 && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-6 w-6"
                  onClick={() =>
                    onChange(effectiveRules.filter((_, i) => i !== index))
                  }
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>

            <Select
              value={kind}
              onValueChange={(v) =>
                updateRule(index, patchForFriendly(rule, v as FriendlyType))
              }
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {selectOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {kind === "once" && (
              <div className="space-y-2">
                <div>
                  <Label className="text-xs">Date</Label>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        className="mt-1 h-8 w-full justify-start px-2 text-xs font-normal"
                      >
                        <CalendarIcon className="mr-2 h-3 w-3" />
                        {runAtParsed.date
                          ? runAtParsed.date.toLocaleDateString()
                          : "Pick a date"}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="single"
                        selected={runAtParsed.date}
                        disabled={{ before: new Date() }}
                        onSelect={(day) =>
                          updateRule(index, {
                            runAt: combineRunAt(day, runAtParsed.time),
                          })
                        }
                      />
                    </PopoverContent>
                  </Popover>
                </div>
                <div>
                  <Label className="text-xs">Time</Label>
                  <Input
                    type="time"
                    value={runAtParsed.time}
                    onChange={(e) =>
                      updateRule(index, {
                        runAt: combineRunAt(runAtParsed.date, e.target.value || "09:00"),
                      })
                    }
                    className="mt-1 h-8 text-xs"
                  />
                </div>
                {oncePast && (
                  <p className="text-[11px] text-destructive">
                    This time is in the past. Choose a future date and time.
                    A completed one-time schedule will not run again after restart.
                  </p>
                )}
              </div>
            )}

            {kind === "cron" && (
              <div>
                <Label className="text-xs">Cron expression</Label>
                <Input
                  value={rule.cronExpression || rule.expression || ""}
                  onChange={(e) =>
                    updateRule(index, {
                      cronExpression: e.target.value,
                      expression: e.target.value,
                    })
                  }
                  placeholder="0 9 * * 1-5"
                  className="mt-1 h-8 font-mono text-xs"
                />
                <p className="mt-1 text-[10px] text-muted-foreground">
                  Advanced. Minute hour day-of-month month day-of-week.
                </p>
              </div>
            )}

            {(kind === "minutes" || kind === "hours") && (
              <div>
                <Label className="text-xs">
                  Every {kind === "minutes" ? "N minutes (1–1440)" : "N hours (1–168)"}
                </Label>
                <Input
                  type="number"
                  min={1}
                  max={kind === "minutes" ? 1440 : 168}
                  value={ruleEvery(rule)}
                  onChange={(e) => setEvery(index, Number(e.target.value) || 1)}
                  className="mt-1 h-8 text-xs"
                />
                <p className="mt-1 text-[10px] text-muted-foreground">
                  {kind === "minutes"
                    ? "Starts at minute 0 of each hour when the interval divides 60 (for example every 15 minutes at :00, :15, :30, :45)."
                    : "Starts at hour 0 in this timezone, at the minute below (for example every 3 hours at 00:07, 03:07, 06:07)."}
                </p>
              </div>
            )}

            {(kind === "days" || kind === "seconds") && (
              <div>
                <Label className="text-xs">
                  Every {kind === "seconds" ? "N seconds" : "N days"}
                </Label>
                <Input
                  type="number"
                  min={kind === "days" ? 2 : 1}
                  value={ruleEvery(rule)}
                  onChange={(e) => setEvery(index, Number(e.target.value) || 1)}
                  className="mt-1 h-8 text-xs"
                />
              </div>
            )}

            {kind === "weekly" && (
              <div className="flex flex-wrap gap-1">
                {WEEKDAYS.map((d) => (
                  <Button
                    key={d.value}
                    type="button"
                    size="sm"
                    variant={
                      (rule.triggerAtDay || []).includes(d.value)
                        ? "default"
                        : "outline"
                    }
                    className="h-7 px-2 text-[10px]"
                    onClick={() => toggleWeekday(index, d.value)}
                  >
                    {d.label}
                  </Button>
                ))}
              </div>
            )}

            {kind === "monthly" && (
              <div>
                <Label className="text-xs">Day of month</Label>
                <Input
                  type="number"
                  min={1}
                  max={31}
                  value={rule.triggerAtDayOfMonth ?? 1}
                  onChange={(e) =>
                    updateRule(index, {
                      triggerAtDayOfMonth: Number(e.target.value) || 1,
                    })
                  }
                  className="mt-1 h-8 text-xs"
                />
                <p className="mt-1 text-[10px] text-muted-foreground">
                  If this day does not exist in a month (for example 31 in February),
                  that month is skipped.
                </p>
              </div>
            )}

            {kind !== "cron" &&
              kind !== "seconds" &&
              kind !== "minutes" &&
              kind !== "once" && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">Hour</Label>
                    <Input
                      type="number"
                      min={0}
                      max={23}
                      value={rule.triggerAtHour ?? 9}
                      onChange={(e) =>
                        updateRule(index, {
                          triggerAtHour: Number(e.target.value) || 0,
                        })
                      }
                      className="mt-1 h-8 text-xs"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Minute</Label>
                    <Input
                      type="number"
                      min={0}
                      max={59}
                      value={rule.triggerAtMinute ?? 0}
                      onChange={(e) =>
                        updateRule(index, {
                          triggerAtMinute: Number(e.target.value) || 0,
                        })
                      }
                      className="mt-1 h-8 text-xs"
                    />
                  </div>
                </div>
              )}

            {kind === "hours" && (
              <div>
                <Label className="text-xs">Minute past the hour</Label>
                <Input
                  type="number"
                  min={0}
                  max={59}
                  value={rule.triggerAtMinute ?? 0}
                  onChange={(e) =>
                    updateRule(index, {
                      triggerAtMinute: Number(e.target.value) || 0,
                    })
                  }
                  className="mt-1 h-8 text-xs"
                />
              </div>
            )}
          </div>
        );
      })}

      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-8 gap-1 text-xs"
        onClick={() => onChange([...effectiveRules, defaultRule()])}
      >
        <Plus className="h-3 w-3" />
        Add rule
      </Button>

      {(previewRows.length > 0 || previewError || cronHints.length > 0) && (
        <div className="rounded border bg-muted/30 p-2 text-[10px]">
          <p className="mb-1 font-medium text-muted-foreground">Next runs</p>
          {cronHints.length > 0 && (
            <ul className="mb-1 space-y-0.5 text-muted-foreground">
              {cronHints.map((hint) => (
                <li key={hint}>{hint}</li>
              ))}
            </ul>
          )}
          {previewError ? (
            <p className="text-destructive">{previewError}</p>
          ) : previewRows.length === 0 ? (
            <p className="text-muted-foreground">No upcoming runs.</p>
          ) : (
            <ul className="space-y-1 text-foreground">
              {previewRows.map((row) => (
                <li key={row.iso || row.label}>
                  {row.date && row.time ? (
                    <>
                      <span className="font-medium">{row.date}</span>
                      {row.weekday ? ` · ${row.weekday}` : ""}
                      {` · ${row.time}`}
                      {row.timezone ? ` · ${row.timezone}` : ""}
                    </>
                  ) : (
                    row.label
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
