/**
 * Common LinkedIn Lead Discovery result normalization.
 * Never fabricates unavailable fields.
 * M10.3.19: additive company / contact / requirement / sourcePlatform paths.
 */

const { matchKeywordsInText, matchCategoriesForKeywords } = require("./keywordEngine");
const { CATEGORY_BY_ID } = require("./keywordLibrary");
const { SOURCE_PLATFORM } = require("./outputContract");

const asString = (value) => {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
};

const asNumber = (value) => {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * Extract budget only when explicitly and unambiguously mentioned.
 * Never invents currency or amounts.
 */
const extractExplicitBudget = (content) => {
  const text = String(content || "");
  if (!text.trim()) return null;
  const budgetIdx = text.search(/\bbudget(?:ed)?\b/i);
  if (budgetIdx < 0) return null;
  const window = text.slice(budgetIdx, budgetIdx + 80);
  const amount = window.match(
    /([$€£]\s*\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?)\s*(k|m|mn|million|thousand)?(?:\s*(usd|inr|eur|gbp|rs\.?))?/i
  );
  if (!amount) return null;
  // Require the amount to appear after the word budget within the window.
  if ((amount.index || 0) < 5) return null;
  return asString(amount[0]);
};

const pickCompanyObject = (raw) => {
  const src =
    raw.company && typeof raw.company === "object" && !Array.isArray(raw.company)
      ? raw.company
      : {};
  const website = asString(
    src.website || raw.companyWebsite || raw.companySite || raw.website
  );
  const linkedinUrl = asString(
    src.linkedinUrl ||
      src.url ||
      raw.companyLinkedInUrl ||
      raw.companyUrl ||
      raw.authorCompanyUrl
  );
  // Never confuse personal /in/ profile with company page.
  const safeCompanyLinkedIn =
    linkedinUrl && /linkedin\.com\/company\//i.test(linkedinUrl)
      ? linkedinUrl
      : linkedinUrl && /linkedin\.com\/in\//i.test(linkedinUrl)
        ? null
        : linkedinUrl;
  const industry = asString(src.industry || raw.industry || raw.companyIndustry);
  const employeeSize = asString(
    src.employeeSize ||
      src.staffCount ||
      src.companySize ||
      raw.employeeSize ||
      raw.companySize
  );
  const foundedYear = asString(
    src.foundedYear || src.founded || raw.foundedYear || raw.yearEstablished
  );
  const annualTurnover = asString(
    src.annualTurnover || src.revenue || raw.annualTurnover || raw.revenue
  );
  const description = asString(
    src.description || raw.companyDescription || raw.aboutCompany
  );
  const company = {
    website,
    linkedinUrl: safeCompanyLinkedIn,
    industry,
    employeeSize,
    foundedYear,
    annualTurnover,
    description,
  };
  const hasAny = Object.values(company).some((v) => v != null);
  return hasAny ? company : null;
};

const pickContactObject = (raw) => {
  const src =
    raw.contact && typeof raw.contact === "object" && !Array.isArray(raw.contact)
      ? raw.contact
      : {};
  // Only explicit business/work email fields — never invent or mark verified.
  const workEmail = asString(
    src.workEmail ||
      src.businessEmail ||
      src.companyEmail ||
      raw.workEmail ||
      raw.businessEmail ||
      raw.companyEmail
  );
  // Only explicit professional/business phone fields.
  const phone = asString(
    src.phone ||
      src.workPhone ||
      src.businessPhone ||
      raw.workPhone ||
      raw.businessPhone ||
      raw.companyPhone
  );
  if (!workEmail && !phone) return null;
  return { workEmail, phone };
};

const normalizeLeadItem = (raw, context = {}) => {
  const provider = context.provider || "opsai_native";
  const queries = context.queries || [];
  const collectedAt = context.collectedAt || new Date().toISOString();
  const content = asString(raw.content || raw.text || raw.postContent);
  const matchedKeywords =
    Array.isArray(raw.matchedKeywords) && raw.matchedKeywords.length
      ? raw.matchedKeywords.map(String)
      : matchKeywordsInText(content || "", queries);
  const matchedCategoryIds =
    Array.isArray(raw.matchedCategoryIds) && raw.matchedCategoryIds.length
      ? raw.matchedCategoryIds.map(String)
      : matchCategoriesForKeywords(matchedKeywords);
  const matchedCategories = matchedCategoryIds
    .map((id) => CATEGORY_BY_ID[id]?.label || id)
    .filter(Boolean);
  const matchedIntentIds = Array.isArray(raw.matchedIntentIds)
    ? raw.matchedIntentIds.map(String)
    : [];

  const author =
    raw.author && typeof raw.author === "object"
      ? {
          name: asString(raw.author.name),
          headline: asString(raw.author.headline || raw.author.title),
          profileUrl: asString(raw.author.profileUrl || raw.author.url),
          company: asString(raw.author.company),
          location: asString(
            raw.author.location ||
              raw.author.geo ||
              raw.author.geoLocation ||
              raw.location
          ),
        }
      : null;

  const engagement = {
    likes: asNumber(raw.engagement?.likes ?? raw.likes ?? raw.numLikes),
    comments: asNumber(
      raw.engagement?.comments ?? raw.comments ?? raw.numComments
    ),
    reposts: asNumber(
      raw.engagement?.reposts ?? raw.reposts ?? raw.numShares
    ),
  };

  const hasEngagement = Object.values(engagement).some((v) => v != null);

  const publishedAt = asString(
    raw.publishedAt || raw.postedAtISO || raw.publishedAtISO || raw.date
  );
  let contentKind = asString(raw.contentKind);
  if (!contentKind) {
    if (content) contentKind = "full";
    else contentKind = "missing";
  }

  const company = pickCompanyObject(raw);
  const contact = pickContactObject(raw);
  const budget =
    asString(raw.requirement?.budget) ||
    asString(raw.budget) ||
    extractExplicitBudget(content);
  const requirement = budget ? { budget } : null;

  return {
    sourcePostId: asString(raw.sourcePostId || raw.urn || raw.id),
    sourcePostUrl: asString(raw.sourcePostUrl || raw.url || raw.postUrl),
    sourcePlatform: SOURCE_PLATFORM,
    content,
    contentKind,
    publishedAt,
    publishedAtVerified:
      publishedAt == null
        ? false
        : raw.publishedAtVerified === true
          ? true
          : false,
    matchedKeywords,
    matchedCategoryIds,
    matchedCategories,
    matchedIntentIds,
    author: author && (author.name || author.profileUrl) ? author : null,
    company,
    contact,
    requirement,
    engagement: hasEngagement ? engagement : null,
    dataProvider: provider,
    collectedAt,
    candidateOpportunity: true,
    qualifiedLead: false,
    sourceAdapter: asString(raw._sourceAdapter) || null,
    _meta: {
      provider: "linkedin_lead_discovery",
      dataProvider: provider,
      resource: context.resource || "lead",
      operation: context.operation || null,
      fixture: Boolean(raw._fixture || context.fixture),
      contentKind,
      publishedAtVerified:
        publishedAt == null ? false : raw.publishedAtVerified === true,
      sourceAdapter: asString(raw._sourceAdapter) || null,
      sourcePlatform: SOURCE_PLATFORM,
    },
  };
};

const normalizeLeadItems = (rows, context = {}) =>
  (Array.isArray(rows) ? rows : []).map((row) => normalizeLeadItem(row, context));

module.exports = {
  normalizeLeadItem,
  normalizeLeadItems,
  extractExplicitBudget,
  pickCompanyObject,
  pickContactObject,
};
