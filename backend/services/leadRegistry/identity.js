/**
 * Stable lead / company / post identity helpers (M13.2.8).
 * Pure functions — no DB. Never use company name alone for automatic matching.
 */

const crypto = require("crypto");

const norm = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\/$/, "")
    .replace(/^https?:\/\/(www\.)?/, "https://")
    .replace(/[?#].*$/, "");

const companySlugFromUrl = (url) => {
  const key = norm(url).replace(
    /\/(posts|about|people|jobs|life|insights|videos|admin)\/?$/i,
    ""
  );
  if (!key.includes("/company/") && !key.includes("/school/")) return "";
  const part = key.includes("/company/")
    ? key.split("/company/")[1]
    : key.split("/school/")[1];
  return part?.split(/[?#/]/)[0] || "";
};

const domainFromWebsite = (website) => {
  const raw = String(website || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];
  return raw || "";
};

const sha16 = (text) =>
  crypto.createHash("sha256").update(String(text || "")).digest("hex").slice(0, 16);

/**
 * Post-level identity: sourcePostId → normalized URL → content fingerprint.
 */
const computePostIdentityKey = (row = {}) => {
  const id = String(row.sourcePostId || row.urn || row.id || "").trim();
  if (id) return `postid:${norm(id)}`;
  const url = norm(row.sourcePostUrl || row.url || row.postUrl || "");
  if (url) return `posturl:${url}`;
  const content = norm(row.content || row.text || "").slice(0, 160);
  if (content) return `postcontent:${sha16(content)}`;
  return null;
};

/**
 * Company identity from verified LinkedIn URL / ID / website domain only.
 * Never from company name alone.
 */
const computeCompanyIdentityKey = (row = {}) => {
  const company =
    row.company && typeof row.company === "object" ? row.company : {};
  const author =
    row.author && typeof row.author === "object" ? row.author : {};

  const companyId = String(
    company.linkedinId || company.companyId || company.id || ""
  ).trim();
  if (companyId && /^\d+$/.test(companyId)) {
    return `companyid:${companyId}`;
  }

  const companyUrl =
    company.linkedinUrl ||
    (/linkedin\.com\/(?:company|school)\//i.test(String(author.profileUrl || ""))
      ? author.profileUrl
      : null);
  const slug = companySlugFromUrl(companyUrl || "");
  if (slug) return `companyslug:${slug}`;

  const domain = domainFromWebsite(company.website || company.websiteUrl || "");
  if (domain && domain.includes(".")) return `companydomain:${domain}`;

  return null;
};

/**
 * Soft requirement fingerprint for “same requirement” detection.
 * Different dates alone do not change the fingerprint.
 */
const computeRequirementFingerprint = (row = {}) => {
  const categories = Array.isArray(row.matchedCategories)
    ? row.matchedCategories.map(String).sort().join("|")
    : Array.isArray(row.matchedCategoryIds)
      ? row.matchedCategoryIds.map(String).sort().join("|")
      : "";
  const phrases = Array.isArray(row.matchedPhrases)
    ? row.matchedPhrases
        .map((p) => (typeof p === "string" ? p : p?.phrase || ""))
        .filter(Boolean)
        .map(norm)
        .sort()
        .join("|")
    : "";
  const content = norm(row.content || "").replace(/\s+/g, " ").slice(0, 240);
  return sha16(`${categories}::${phrases}::${content}`);
};

/**
 * Stable leadId for the chosen dedupe policy.
 * company → company identity (fallback post)
 * post → post identity
 */
const computeLeadId = ({
  workspaceId,
  sourcePlatform = "linkedin",
  dedupePolicy = "post",
  postIdentityKey,
  companyIdentityKey,
} = {}) => {
  const policy = String(dedupePolicy || "post").toLowerCase();
  const platform = String(sourcePlatform || "linkedin").toLowerCase();
  const ws = String(workspaceId || "ws");
  if (policy === "company" && companyIdentityKey) {
    return `ld_${sha16(`${ws}|${platform}|company|${companyIdentityKey}`)}`;
  }
  if (postIdentityKey) {
    return `ld_${sha16(`${ws}|${platform}|post|${postIdentityKey}`)}`;
  }
  if (companyIdentityKey) {
    return `ld_${sha16(`${ws}|${platform}|company|${companyIdentityKey}`)}`;
  }
  // Stable anonymous fallback — never randomize per execution.
  return `ld_${sha16(`${ws}|${platform}|anon|missing-identity`)}`;
};

module.exports = {
  norm,
  companySlugFromUrl,
  domainFromWebsite,
  computePostIdentityKey,
  computeCompanyIdentityKey,
  computeRequirementFingerprint,
  computeLeadId,
  sha16,
};
