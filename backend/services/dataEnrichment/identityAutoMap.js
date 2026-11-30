/**
 * Automatic identity field mapping for Data Enrichment (M13.2.2).
 * LinkedIn nested 20-path schema + flat Google Sheets headers via aliases.
 */

const { DEFAULT_INPUT_MAP } = require("./constants");
const { getPath } = require("./paths");

const ALIASES = Object.freeze({
  fullName: [
    "author.name",
    "Lead Name",
    "Author Name",
    "Full Name",
    "Name",
    "name",
  ],
  linkedinProfileUrl: [
    "author.profileUrl",
    "LinkedIn Profile URL",
    "Profile URL",
    "profileUrl",
    "LinkedIn URL",
  ],
  companyName: [
    "author.company",
    "Company Name",
    "Company",
    "company",
    "company.name",
  ],
  companyWebsite: [
    "company.website",
    "Company Website",
    "Website",
    "website",
    "Domain",
    "domain",
  ],
  companyLinkedInUrl: [
    "company.linkedinUrl",
    "Company LinkedIn URL",
    "companyLinkedInUrl",
  ],
  workEmail: [
    "contact.workEmail",
    "Work Email",
    "Email",
    "email",
    "Business Email",
  ],
  sourcePostUrl: [
    "sourcePostUrl",
    "LinkedIn Post URL",
    "Post URL",
    "Source Post URL",
  ],
  requirementContent: ["content", "Content", "Post Content", "Requirement"],
});

const normalizeKey = (k) =>
  String(k || "")
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, " ");

const collectKeys = (obj, prefix = "", out = []) => {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    out.push(path);
    if (v && typeof v === "object" && !Array.isArray(v)) {
      collectKeys(v, path, out);
    }
  }
  return out;
};

const findAliasPath = (sample, aliases) => {
  if (!sample || typeof sample !== "object") return null;
  const keys = collectKeys(sample);
  const keyNorm = new Map(keys.map((k) => [normalizeKey(k), k]));
  // Prefer exact path matches in order.
  for (const alias of aliases) {
    if (getPath(sample, alias) != null && getPath(sample, alias) !== "") {
      return alias;
    }
  }
  for (const alias of aliases) {
    const hit = keyNorm.get(normalizeKey(alias));
    if (hit) return hit;
  }
  // Flat sheet: top-level key equals alias label.
  for (const alias of aliases) {
    if (
      Object.prototype.hasOwnProperty.call(sample, alias) &&
      sample[alias] != null &&
      sample[alias] !== ""
    ) {
      return alias;
    }
  }
  return null;
};

const hasValue = (sample, pathText) => {
  const v = getPath(sample, pathText);
  return v != null && v !== "";
};

/**
 * Fill inputMap from sample. Preserve non-default saved mappings.
 * Prefer paths that actually resolve on the sample (Sheets headers vs nested LinkedIn).
 */
const autoDetectInputMap = (sampleItem, existingMap = {}) => {
  const explicit = existingMap && typeof existingMap === "object" ? existingMap : {};
  const sample =
    sampleItem && typeof sampleItem === "object" && sampleItem.json
      ? sampleItem.json
      : sampleItem;
  const out = {};
  for (const [key, aliases] of Object.entries(ALIASES)) {
    const saved = String(explicit[key] || "").trim();
    const defaultPath = DEFAULT_INPUT_MAP[key] || "";
    // Non-default user override always wins.
    if (saved && saved !== defaultPath) {
      out[key] = saved;
      continue;
    }
    // Default / empty: prefer a path that resolves on this sample.
    if (saved && sample && hasValue(sample, saved)) {
      out[key] = saved;
      continue;
    }
    const detected = findAliasPath(sample, aliases);
    out[key] = detected || saved || defaultPath;
  }
  return out;
};

module.exports = {
  ALIASES,
  autoDetectInputMap,
  findAliasPath,
  normalizeKey,
};
