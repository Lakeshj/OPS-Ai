/**
 * M10.3.17 — Schedule Trigger date/time UX + recurrence reliability (offline).
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DateTime } = require("luxon");

let passed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
};

const {
  normalizeScheduleNodeData,
  validateScheduleRule,
  validateScheduleNodeData,
  classifyScheduleStrategy,
  ruleToCron,
  getNextScheduleOccurrence,
  getNextScheduleOccurrences,
  formatOccurrencePreview,
  formatOccurrenceParts,
  describeCronExpression,
  describeScheduleRule,
  mergeOccurrencePreviews,
  buildScheduleIdempotencyKey,
  SCHEDULE_STRATEGIES,
} = require("../utils/scheduleRecurrence");
const { buildTestTriggerPayload } = require("../utils/scheduleRules");
const {
  registerWorkflow,
  unregisterWorkflow,
  getRegistrationCount,
} = require("../services/workflowScheduler.service");

const afterAt = (iso, zone = "UTC") => DateTime.fromISO(iso, { zone });

(async () => {
  console.log("\nM10.3.17 Schedule Trigger date/time UX");

  check("M10317-1 Run once future occurrence", () => {
    const rule = {
      triggerInterval: "once",
      runAt: "2026-12-01T14:30:00",
      timezone: "Asia/Kolkata",
    };
    assert.strictEqual(validateScheduleRule(rule).length, 0);
    const next = getNextScheduleOccurrence(rule, {
      after: afterAt("2026-11-01T00:00:00", "Asia/Kolkata"),
    });
    assert.strictEqual(next.toFormat("yyyy-MM-dd HH:mm"), "2026-12-01 14:30");
    assert.strictEqual(next.zoneName, "Asia/Kolkata");
    const occ = getNextScheduleOccurrences(rule, {
      count: 5,
      after: afterAt("2026-11-01T00:00:00", "Asia/Kolkata"),
    });
    assert.strictEqual(occ.length, 1);
  });

  check("M10317-2 Run once past does not emit another occurrence", () => {
    const rule = {
      triggerInterval: "once",
      runAt: "2020-01-01T09:00:00",
      timezone: "UTC",
    };
    const next = getNextScheduleOccurrence(rule, {
      after: afterAt("2026-01-01T00:00:00"),
    });
    assert.strictEqual(next, null);
    assert.strictEqual(validateScheduleRule(rule).length, 0);
  });

  check("M10317-3 Daily / weekly / monthly still match engine", () => {
    const daily = {
      triggerInterval: "days",
      daysInterval: 1,
      triggerAtHour: 9,
      triggerAtMinute: 30,
    };
    const weekly = {
      triggerInterval: "weeks",
      weeksInterval: 1,
      triggerAtDay: [1, 3],
      triggerAtHour: 8,
      triggerAtMinute: 0,
    };
    const monthly = {
      triggerInterval: "months",
      monthsInterval: 1,
      triggerAtDayOfMonth: 31,
      triggerAtHour: 10,
      triggerAtMinute: 0,
    };
    assert.strictEqual(
      getNextScheduleOccurrence(daily, {
        after: afterAt("2025-01-01T08:00:00.000Z"),
      }).toISO(),
      "2025-01-01T09:30:00.000Z"
    );
    const weekNext = getNextScheduleOccurrence(weekly, {
      after: afterAt("2025-01-01T00:00:00.000Z"),
    });
    assert.ok(["1", "3"].includes(String(weekNext.weekday === 7 ? 0 : weekNext.weekday)));
    const months = getNextScheduleOccurrences(monthly, {
      count: 3,
      after: afterAt("2025-01-30T10:00:00.000Z"),
    }).map((d) => d.toISODate());
    assert.deepStrictEqual(months, ["2025-01-31", "2025-03-31", "2025-05-31"]);
  });

  check("M10317-4 Interval minutes/hours + bounds", () => {
    const mins = {
      triggerInterval: "minutes",
      minutesInterval: 15,
    };
    assert.strictEqual(
      getNextScheduleOccurrence(mins, {
        after: afterAt("2025-01-01T10:07:00.000Z"),
      }).toISO(),
      "2025-01-01T10:15:00.000Z"
    );
    const tooBig = validateScheduleRule({
      triggerInterval: "minutes",
      minutesInterval: 2000,
    });
    assert.ok(tooBig.length > 0);
    const hours = {
      triggerInterval: "hours",
      hoursInterval: 3,
      triggerAtMinute: 7,
    };
    assert.strictEqual(
      getNextScheduleOccurrence(hours, {
        after: afterAt("2025-01-01T10:20:00.000Z"),
      }).toISO(),
      "2025-01-01T12:07:00.000Z"
    );
  });

  check("M10317-5 Custom cron validate + describe", () => {
    const ok = { triggerInterval: "cron", cronExpression: "0 9 * * 1" };
    assert.strictEqual(validateScheduleRule(ok).length, 0);
    assert.match(describeCronExpression("0 9 * * 1"), /Monday/i);
    const bad = { triggerInterval: "cron", cronExpression: "not a cron" };
    assert.ok(validateScheduleRule(bad).length > 0);
  });

  check("M10317-6 IST vs UTC next occurrence differs", () => {
    const spec = {
      triggerInterval: "days",
      daysInterval: 1,
      triggerAtHour: 9,
      triggerAtMinute: 0,
    };
    const utc = getNextScheduleOccurrence(
      { ...spec, timezone: "UTC" },
      { after: afterAt("2025-06-01T00:00:00.000Z", "UTC") }
    );
    const ist = getNextScheduleOccurrence(
      { ...spec, timezone: "Asia/Kolkata" },
      { after: afterAt("2025-06-01T00:00:00.000Z", "Asia/Kolkata") }
    );
    assert.notStrictEqual(utc.toMillis(), ist.toMillis());
    assert.ok(describeScheduleRule({ ...spec, timezone: "Asia/Kolkata" }).includes("Asia/Kolkata"));
  });

  check("M10317-7 DST spring-forward still shifts 02:30", () => {
    const rule = {
      triggerInterval: "days",
      daysInterval: 1,
      triggerAtHour: 2,
      triggerAtMinute: 30,
      timezone: "America/New_York",
    };
    const next = getNextScheduleOccurrence(rule, {
      after: afterAt("2025-03-08T10:00:00.000-05:00", "America/New_York"),
    });
    assert.strictEqual(next.toFormat("yyyy-MM-dd HH:mm"), "2025-03-09 03:30");
  });

  check("M10317-8 Overlapping rules share occurrence idempotency key", () => {
    const dt = DateTime.fromISO("2025-01-01T09:00:00.000Z", { zone: "UTC" });
    const a = buildScheduleIdempotencyKey("wf", "n1", "rule-a", dt, "UTC");
    const b = buildScheduleIdempotencyKey("wf", "n1", "rule-b", dt, "UTC");
    assert.strictEqual(a, b);
    assert.ok(!a.includes("rule-a"));
  });

  check("M10317-9 Next-run preview label includes weekday and timezone", () => {
    const dt = DateTime.fromISO("2025-01-06T09:00:00.000Z", { zone: "UTC" });
    const label = formatOccurrencePreview(dt, "UTC");
    assert.match(label, /Mon/);
    assert.match(label, /UTC/);
    const parts = formatOccurrenceParts(dt, "Asia/Kolkata");
    assert.ok(parts.weekday);
    assert.ok(parts.time);
    assert.strictEqual(parts.timezone, "Asia/Kolkata");
  });

  check("M10317-10 Merge overlapping preview instants", () => {
    const merged = mergeOccurrencePreviews(
      [
        { iso: "2025-01-01T09:00:00.000Z", timezone: "UTC", label: "a" },
        { iso: "2025-01-01T09:00:00.000Z", timezone: "UTC", label: "dup" },
        { iso: "2025-01-01T10:00:00.000Z", timezone: "UTC", label: "b" },
      ],
      5
    );
    assert.strictEqual(merged.length, 2);
  });

  check("M10317-11 Draft not registered; active is; pause unregisters", () => {
    const def = {
      nodes: [
        {
          id: "s1",
          type: "schedule",
          data: {
            timezone: "UTC",
            scheduleRules: [
              {
                id: "r1",
                triggerInterval: "days",
                daysInterval: 1,
                triggerAtHour: 9,
                triggerAtMinute: 0,
              },
            ],
          },
        },
      ],
    };
    registerWorkflow({
      id: "wf-m10317-draft",
      status: "draft",
      definition_json: JSON.stringify(def),
    });
    assert.strictEqual(getRegistrationCount("wf-m10317-draft"), 0);
    registerWorkflow({
      id: "wf-m10317-on",
      status: "active",
      definition_json: JSON.stringify(def),
    });
    assert.ok(getRegistrationCount("wf-m10317-on") >= 1);
    unregisterWorkflow("wf-m10317-on");
    assert.strictEqual(getRegistrationCount("wf-m10317-on"), 0);
  });

  check("M10317-12 Legacy cron still normalizes", () => {
    const data = normalizeScheduleNodeData({ cron: "0 9 * * 1" });
    assert.ok(data.scheduleRules.length > 0);
    assert.strictEqual(validateScheduleNodeData(data).length, 0);
    assert.ok(ruleToCron(data.scheduleRules[0]));
  });

  check("M10317-13 Production payload uses scheduledAt not sample date", () => {
    const payload = buildTestTriggerPayload(
      "Asia/Kolkata",
      "2026-03-15T08:30:00.000Z"
    );
    assert.strictEqual(payload.timestamp, "2026-03-15T08:30:00.000Z");
    assert.match(String(payload.Timezone), /Asia\/Kolkata/);
    assert.doesNotMatch(String(payload["Readable date"]), /September 1st 2026/);
  });

  check("M10317-14 Scheduler uses occurrence-level claim key", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../services/workflowScheduler.service.js"),
      "utf8"
    );
    assert.match(src, /buildScheduleIdempotencyKey/);
    assert.match(src, /status !== "active"/);
  });

  check("M10317-15 No LinkedIn / Sheets / OAuth edits in this milestone files", () => {
    const rec = fs.readFileSync(
      path.join(__dirname, "../utils/scheduleRecurrence.js"),
      "utf8"
    );
    assert.doesNotMatch(rec, /linkedin/i);
    assert.doesNotMatch(rec, /googleSheets/);
  });

  check("M10317-16 Once classifies as anchored not cron", () => {
    assert.strictEqual(
      classifyScheduleStrategy({ triggerInterval: "once", runAt: "2026-12-01T09:00:00" }),
      SCHEDULE_STRATEGIES.ANCHORED
    );
    assert.strictEqual(
      ruleToCron({ triggerInterval: "once", runAt: "2026-12-01T09:00:00" }),
      null
    );
  });

  console.log(`\nM10.3.17 checks passed: ${passed}`);
  console.log(process.exitCode ? "M10.3.17 FAIL" : "M10.3.17 PASS (offline)");
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
