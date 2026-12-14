/**
 * M13.2.14 — Additive buyer-priority query variants (do not replace master phrases).
 */

const BUYER_PRIORITY_VARIANTS = Object.freeze({
  digital_marketing: [
    "Looking for a digital marketing agency",
    "Can anyone recommend a digital marketing agency",
    "Seeking a digital marketing partner for our brand",
    "Inviting proposals from digital marketing agencies",
  ],
  seo: [
    "Looking for an SEO agency",
    "Need an SEO partner for our website",
    "Seeking an external SEO consultant",
    "SEO agency recommendations required",
  ],
  ai_visibility: [
    "Looking for a GEO agency",
    "Need an AEO agency",
    "Seeking an agency for ChatGPT visibility",
    "Looking for an AI search optimization partner",
  ],
  performance_marketing: [
    "Looking for a performance marketing agency",
    "Need an agency to manage our Google Ads",
    "Seeking a Meta Ads agency",
    "Looking for a paid media partner",
  ],
  social_media_marketing: [
    "Looking for a social media agency",
    "Need an agency to manage our social media accounts",
    "Seeking a content creation partner",
    "Looking for social media agency recommendations",
  ],
  influencer_marketing: [
    "Looking for an influencer marketing agency",
    "Seeking an agency to manage influencer campaigns",
    "Need creators for an upcoming brand campaign",
    "Looking for an influencer outreach partner",
  ],
  website_design_development: [
    "Looking for a website development agency",
    "Need a developer for our company website",
    "Looking for an e-commerce development partner",
    "Seeking proposals for a website redesign",
  ],
  branding_digital_pr: [
    "Looking for a branding agency",
    "Seeking a digital PR agency",
    "Need an online reputation management partner",
    "Looking for an agency to manage our brand strategy",
  ],
  b2b_lead_generation: [
    "Looking for a B2B lead generation agency",
    "Need an appointment-setting partner",
    "Seeking an agency for LinkedIn outreach",
    "Looking for a demand generation partner",
  ],
  general_agency_outsourcing: [
    "Looking for an agency partner",
    "Seeking a white-label marketing agency",
    "Looking to outsource marketing services",
    "Inviting proposals from marketing vendors",
  ],
});

const normalizeSearchStrategy = (value) => {
  const raw = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (raw === "buyer_priority" || raw === "buyerpriority" || raw === "buyer") {
    return "buyer_priority";
  }
  if (
    raw === "direct" ||
    raw === "direct_keyword" ||
    raw === "direct_keyword_search" ||
    raw === "direct_keywords"
  ) {
    return "direct";
  }
  if (raw === "existing" || raw === "existing_search" || raw === "") {
    return "existing";
  }
  // Unknown explicit values fall back to existing (never invent a new strategy).
  return "existing";
};

/**
 * Prepend additive buyer-priority variants for selected categories.
 * Never removes master phrases.
 */
const prependBuyerPriorityVariants = (perCategoryLists = []) => {
  const out = [];
  for (const entry of Array.isArray(perCategoryLists) ? perCategoryLists : []) {
    const id = entry?.categoryId || null;
    const variants = id && BUYER_PRIORITY_VARIANTS[id] ? BUYER_PRIORITY_VARIANTS[id] : [];
    const queries = [];
    const seen = new Set();
    for (const q of [...variants, ...(entry.queries || [])]) {
      const key = String(q || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
      if (!key || seen.has(key)) continue;
      seen.add(key);
      queries.push(String(q).trim());
    }
    out.push({ categoryId: id, queries });
  }
  return out;
};

module.exports = {
  BUYER_PRIORITY_VARIANTS,
  normalizeSearchStrategy,
  prependBuyerPriorityVariants,
};
