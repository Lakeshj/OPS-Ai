/**
 * Schedule rule helpers — delegates to scheduleRecurrence (Part 7).
 */

const {
  normalizeScheduleNodeData,
  ruleToCron,
  rulesToCrons,
  requiresAnchorScheduling,
  validateScheduleNodeData,
  validateScheduleRule,
  getNextScheduleOccurrence,
  getNextScheduleOccurrences,
  ensureRecurrenceAnchors,
  formatOccurrencePreview,
  classifyScheduleStrategy,
  SCHEDULE_STRATEGIES,
} = require("./scheduleRecurrence");

const { normalizeScheduleRule } = require("../config/nodeContract");

const formatTimezoneWithOffset = (timezone, at = new Date()) => {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      timeZoneName: "longOffset",
    }).formatToParts(at);
    const raw = parts.find((p) => p.type === "timeZoneName")?.value || "";
    const offset = raw.replace(/^GMT/, "UTC").replace(/^UTC(?=[+-])/, "UTC");
    return offset && offset !== timezone ? `${timezone} (${offset})` : timezone;
  } catch {
    return timezone;
  }
};

const buildTestTriggerPayload = (timezone = "UTC", at = null) => {
  const now = at ? new Date(at) : new Date();
  const instant = Number.isNaN(now.getTime()) ? new Date() : now;
  const readable = instant.toLocaleString("en-US", {
    timeZone: timezone,
    dateStyle: "long",
    timeStyle: "medium",
  });
  const readableTime = instant.toLocaleString("en-US", {
    timeZone: timezone,
    timeStyle: "medium",
  });
  const dayName = instant.toLocaleString("en-US", {
    weekday: "long",
    timeZone: timezone,
  });
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(instant);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "00";
  const tzLabel = formatTimezoneWithOffset(timezone, instant);
  return {
    timestamp: instant.toISOString(),
    "Readable date": readable,
    "Readable time": readableTime,
    "Day of week": dayName,
    Year: get("year"),
    Month: instant.toLocaleString("en-US", { month: "long", timeZone: timezone }),
    "Day of month": get("day"),
    Hour: get("hour"),
    Minute: get("minute"),
    Second: get("second"),
    Timezone: tzLabel,
    readableDate: readable,
    dayOfWeek: dayName,
    dayOfMonth: get("day"),
    timezone,
  };
};

module.exports = {
  normalizeScheduleRule,
  normalizeScheduleNodeData,
  ruleToCron,
  rulesToCrons,
  requiresAnchorScheduling,
  validateScheduleNodeData,
  validateScheduleRule,
  getNextScheduleOccurrence,
  getNextScheduleOccurrences,
  ensureRecurrenceAnchors,
  formatOccurrencePreview,
  classifyScheduleStrategy,
  SCHEDULE_STRATEGIES,
  buildTestTriggerPayload,
};
