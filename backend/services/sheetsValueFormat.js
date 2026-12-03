/**
 * Generic Google Sheets mapping value formatting (M13.2.6).
 * Not LinkedIn-specific — any mapped field may opt into date formatting.
 */

const DATE_PATTERNS = new Set([
  "DD/MM/YYYY",
  "DD-MM-YYYY",
  "YYYY-MM-DD",
  "DD MMM YYYY",
]);

const VALUE_FORMATS = new Set(["original", "date_only", "date_time"]);

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const normalizeValueFormat = (raw) => {
  const v = String(raw || "original")
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, "_");
  if (v === "date" || v === "dateonly") return "date_only";
  if (v === "datetime" || v === "date_and_time") return "date_time";
  return VALUE_FORMATS.has(v) ? v : "original";
};

const normalizeDatePattern = (raw) => {
  // M13.2.9 — business default is ISO calendar date (YYYY-MM-DD).
  // Explicit saved patterns (including DD/MM/YYYY) are preserved.
  const p = String(raw || "YYYY-MM-DD").trim().toUpperCase();
  if (p === "DD MMM YYYY") return "DD MMM YYYY";
  return DATE_PATTERNS.has(p) ? p : "YYYY-MM-DD";
};

/**
 * Parse incoming timestamp without substituting "now".
 * Returns null for missing/invalid values.
 */
const parseTimestamp = (raw) => {
  if (raw == null || raw === "") return null;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    // Epoch ms vs seconds heuristic.
    const ms = raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : null;
    if (ms == null) return null;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const text = String(raw).trim();
  if (!text) return null;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Parts of `date` in IANA timezone (falls back to UTC).
 */
const zonedParts = (date, timeZone) => {
  const zone = String(timeZone || "UTC").trim() || "UTC";
  try {
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const parts = Object.fromEntries(
      fmt.formatToParts(date).map((p) => [p.type, p.value])
    );
    return {
      year: Number(parts.year),
      month: Number(parts.month),
      day: Number(parts.day),
      hour: Number(parts.hour),
      minute: Number(parts.minute),
      second: Number(parts.second),
      timeZone: zone,
    };
  } catch {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      timeZone: "UTC",
    };
  }
};

const pad2 = (n) => String(n).padStart(2, "0");

const formatDateParts = (parts, pattern, { includeTime = false } = {}) => {
  const yyyy = String(parts.year);
  const mm = pad2(parts.month);
  const dd = pad2(parts.day);
  const mon = MONTHS[Math.max(0, Math.min(11, parts.month - 1))] || mm;
  let dateText = `${dd}/${mm}/${yyyy}`;
  switch (pattern) {
    case "DD-MM-YYYY":
      dateText = `${dd}-${mm}-${yyyy}`;
      break;
    case "YYYY-MM-DD":
      dateText = `${yyyy}-${mm}-${dd}`;
      break;
    case "DD MMM YYYY":
      dateText = `${dd} ${mon} ${yyyy}`;
      break;
    case "DD/MM/YYYY":
    default:
      dateText = `${dd}/${mm}/${yyyy}`;
      break;
  }
  if (!includeTime) return dateText;
  return `${dateText} ${pad2(parts.hour)}:${pad2(parts.minute)}`;
};

/**
 * Google Sheets date serial (compatible with Sheets / Excel 1900 system).
 */
const toSheetsSerial = (parts) => {
  const utc = Date.UTC(parts.year, parts.month - 1, parts.day);
  const epoch = Date.UTC(1899, 11, 30);
  const days = Math.floor((utc - epoch) / 86400000);
  if (!includeTimeParts(parts)) return days;
  const fraction =
    (parts.hour * 3600 + parts.minute * 60 + parts.second) / 86400;
  return days + fraction;
};

const includeTimeParts = (parts) =>
  parts.hour !== 0 || parts.minute !== 0 || parts.second !== 0;

/**
 * Apply mapping format. Returns { value, present, sheetsNumberFormat? }.
 * Missing/invalid timestamps → absent (do not invent execution date).
 */
const formatMappedValue = (
  raw,
  {
    valueFormat = "original",
    datePattern = "YYYY-MM-DD",
    timezone = "UTC",
    preferSheetsSerial = true,
  } = {}
) => {
  const fmt = normalizeValueFormat(valueFormat);
  if (fmt === "original") {
    return { value: raw, present: raw != null && raw !== "", format: fmt };
  }
  const date = parseTimestamp(raw);
  if (!date) {
    return { value: "", present: false, format: fmt, reason: "invalid_or_missing_timestamp" };
  }
  const pattern = normalizeDatePattern(datePattern);
  const parts = zonedParts(date, timezone);
  const includeTime = fmt === "date_time";
  const text = formatDateParts(parts, pattern, { includeTime });

  // Prefer native Sheets serial + number format so dates sort/filter correctly.
  if (preferSheetsSerial && (fmt === "date_only" || fmt === "date_time")) {
    const serial = toSheetsSerial(
      includeTime
        ? parts
        : { ...parts, hour: 0, minute: 0, second: 0 }
    );
    const numberFormat =
      fmt === "date_time"
        ? patternToSheetsNumberFormat(pattern, true)
        : patternToSheetsNumberFormat(pattern, false);
    return {
      value: serial,
      displayText: text,
      present: true,
      format: fmt,
      sheetsNumberFormat: numberFormat,
      sheetsSerial: true,
    };
  }

  return { value: text, present: true, format: fmt };
};

const patternToSheetsNumberFormat = (pattern, withTime) => {
  let dateFmt = "dd/mm/yyyy";
  switch (pattern) {
    case "DD-MM-YYYY":
      dateFmt = "dd-mm-yyyy";
      break;
    case "YYYY-MM-DD":
      dateFmt = "yyyy-mm-dd";
      break;
    case "DD MMM YYYY":
      dateFmt = "dd mmm yyyy";
      break;
    default:
      dateFmt = "dd/mm/yyyy";
  }
  return withTime ? `${dateFmt} hh:mm` : dateFmt;
};

module.exports = {
  DATE_PATTERNS,
  VALUE_FORMATS,
  normalizeValueFormat,
  normalizeDatePattern,
  parseTimestamp,
  zonedParts,
  formatDateParts,
  formatMappedValue,
  toSheetsSerial,
  patternToSheetsNumberFormat,
};
