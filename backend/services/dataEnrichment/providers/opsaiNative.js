/**
 * OpsAi Native enrichment — no external cost.
 * Extracts explicit requirement / identity signals already present in the item.
 * M13.2.12: Stage 1 native post extraction for email / website / phone / company.
 */

const {
  extractExplicitBudget,
  extractCompanyFromHeadline,
  isCompanyLinkedInUrl,
} = require("../../linkedinLeadDiscovery/normalize");
const {
  matchCategoriesFromContent,
} = require("../../linkedinLeadDiscovery/keywordEngine");
const { CATEGORY_BY_ID } = require("../../linkedinLeadDiscovery/keywordLibrary");
const {
  extractFromPostContent,
} = require("../nativePostExtraction");

const asString = (v) => {
  if (v == null) return null;
  const t = String(v).trim();
  return t || null;
};

const extractDuration = (content) => {
  const text = String(content || "");
  const m = text.match(
    /\b(?:for|over|within)\s+(\d+\s*(?:days?|weeks?|months?|quarters?|years?)|a\s+(?:week|month|quarter|year)|short[- ]term|long[- ]term)\b/i
  );
  return m ? asString(m[0]) : null;
};

const extractCommercialModel = (content) => {
  const text = String(content || "");
  if (/\bretainer\b/i.test(text)) return "retainer";
  if (/\bproject[- ]based\b|\bone[- ]time project\b|\bfixed[- ]price\b/i.test(text))
    return "project";
  if (/\bhourly\b|\bper hour\b/i.test(text)) return "hourly";
  if (/\bwhite[- ]?label\b/i.test(text)) return "white_label";
  if (/\boutsource|outsourcing\b/i.test(text)) return "outsourcing";
  return null;
};

const extractRequirementSummary = (content) => {
  const text = asString(content);
  if (!text) return null;
  // Keep original content untouched; summary is additive.
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= 280) return trimmed;
  return `${trimmed.slice(0, 277)}...`;
};

/**
 * @returns {{ patch: Record<string, any>, fieldMeta: Record<string, object>, lookups: number, candidates?: object, extractedFieldCount?: number }}
 */
const enrichNative = ({ identity, missingFields, item }) => {
  const missing = new Set(missingFields || []);
  const patch = {};
  const fieldMeta = {};
  const content = identity.requirementContent || item?.content || "";
  const retrievedAt = new Date().toISOString();
  const mark = (path, value, extra = {}) => {
    if (!missing.has(path) || value == null || value === "") return;
    patch[path] = value;
    fieldMeta[path] = {
      provider: "opsai_native",
      sourceReference: "incoming_item_or_content",
      retrievedAt,
      matchConfidence: "high",
      verificationStatus: "not_applicable",
      valueKind: "confirmed",
      ...extra,
    };
  };

  if (missing.has("requirement.budget")) {
    mark("requirement.budget", extractExplicitBudget(content));
  }
  if (missing.has("requirement.duration")) {
    mark("requirement.duration", extractDuration(content));
  }
  if (missing.has("requirement.commercialModel")) {
    mark(
      "requirement.commercialModel",
      extractCommercialModel(content)
    );
  }
  if (missing.has("requirement.summary")) {
    mark("requirement.summary", extractRequirementSummary(content), {
      note: "Additive summary; original content preserved.",
    });
  }
  if (missing.has("matchedCategories")) {
    const ids = matchCategoriesFromContent(content);
    const labels = ids
      .map((id) => CATEGORY_BY_ID[id]?.label || id)
      .filter(Boolean);
    if (labels.length) mark("matchedCategories", labels);
  }

  // Company-page author → company linkedin / company name when missing.
  const profileUrl = identity.personLinkedInUrl || item?.author?.profileUrl;
  if (missing.has("author.company") && isCompanyLinkedInUrl(profileUrl)) {
    mark("author.company", identity.fullName || item?.author?.name, {
      matchConfidence: "high",
    });
  }
  if (
    missing.has("company.linkedinUrl") &&
    isCompanyLinkedInUrl(identity.companyLinkedInUrl || profileUrl)
  ) {
    mark(
      "company.linkedinUrl",
      identity.companyLinkedInUrl || profileUrl,
      { matchConfidence: "high" }
    );
  }
  if (missing.has("author.company") && item?.author?.headline) {
    mark(
      "author.company",
      extractCompanyFromHeadline(item.author.headline),
      { matchConfidence: "medium", sourceReference: "author.headline" }
    );
  }

  // Pass through explicit structured fields already on the item under alternate keys.
  if (missing.has("company.website") && item?.website) {
    mark("company.website", asString(item.website));
  }

  // M13.2.12 — reusable Stage 1 native post extraction (email/web/phone/company).
  const postExtract = extractFromPostContent(content, {
    missingFields: [...missing].filter((f) => patch[f] == null),
    item,
  });
  Object.assign(patch, postExtract.patch);
  Object.assign(fieldMeta, postExtract.fieldMeta);

  // Attach non-canonical candidates for review (never overwrite author.company with client).
  if (postExtract.candidates?.requestingBusiness) {
    patch._nativeCandidates = {
      ...(item?._nativeCandidates || {}),
      requestingBusiness: postExtract.candidates.requestingBusiness,
      companies: postExtract.candidates.companies || [],
      emails: (postExtract.candidates.emails || []).map((e) => ({
        role: e.role,
        contextual: e.contextual,
        // Never put raw email into diagnostics elsewhere; keep on item only.
        email: e.email,
      })),
    };
  }

  return {
    patch,
    fieldMeta,
    lookups: 0,
    provider: "opsai_native",
    candidates: postExtract.candidates,
    extractedFieldCount: Object.keys(patch).length,
  };
};

module.exports = {
  enrichNative,
  extractDuration,
  extractCommercialModel,
  extractRequirementSummary,
};
