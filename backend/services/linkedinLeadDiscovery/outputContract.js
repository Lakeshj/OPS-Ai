/**
 * LinkedIn Lead Discovery declared item output contract (M10.3.19).
 * Additive enrichment-ready paths. Google Sheets may map these; Sheets itself
 * remains universal and does not hardcode this list.
 */

const SHEETS_COMPAT_PATHS = Object.freeze([
  "author.name",
  "author.headline",
  "author.profileUrl",
  "author.company",
  "company.website",
  "company.linkedinUrl",
  "contact.workEmail",
  "contact.phone",
  "author.location",
  "company.industry",
  "company.employeeSize",
  "company.foundedYear",
  "company.annualTurnover",
  "company.description",
  "sourcePostUrl",
  "publishedAt",
  "matchedCategories",
  "content",
  "requirement.budget",
  "sourcePlatform",
]);

const LEGACY_COMPAT_PATHS = Object.freeze([
  "sourcePostId",
  "dataProvider",
  "collectedAt",
  "matchedKeywords",
  "matchedIntentIds",
  "engagement.likes",
  "engagement.comments",
  "engagement.reposts",
  "candidateOpportunity",
  "qualifiedLead",
  "sourceAdapter",
]);

module.exports = {
  SHEETS_COMPAT_PATHS,
  LEGACY_COMPAT_PATHS,
  SOURCE_PLATFORM: "linkedin",
};
