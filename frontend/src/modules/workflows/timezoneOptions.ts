const FALLBACK_ZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Kolkata",
  "Asia/Calcutta",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
];

export function listIanaTimezones(): string[] {
  let zones: string[] = FALLBACK_ZONES;
  try {
    const intlZones =
      typeof Intl !== "undefined" && "supportedValuesOf" in Intl
        ? Intl.supportedValuesOf("timeZone")
        : [];
    if (intlZones.length > 0) zones = [...intlZones];
  } catch {
    zones = FALLBACK_ZONES;
  }
  if (!zones.includes("Asia/Kolkata")) zones = [...zones, "Asia/Kolkata"];
  if (!zones.includes("UTC")) zones = ["UTC", ...zones];
  return zones;
}

export function timezoneOffsetLabel(tz: string, at: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      timeZoneName: "longOffset",
    }).formatToParts(at);
    const raw = parts.find((p) => p.type === "timeZoneName")?.value || "";
    return raw.replace(/^GMT/, "UTC") || "UTC";
  } catch {
    return "";
  }
}

export function timezoneDisplayName(tz: string): string {
  return tz.replace(/_/g, " ");
}

export function timezoneOptionLabel(tz: string, at: Date = new Date()): string {
  const offset = timezoneOffsetLabel(tz, at);
  return offset ? `${timezoneDisplayName(tz)} (${offset})` : timezoneDisplayName(tz);
}

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function resolveInitialScheduleTimezone(workflowTimezone?: string): string {
  const fromWorkflow = String(workflowTimezone || "").trim();
  if (fromWorkflow) return fromWorkflow;
  return browserTimezone();
}
