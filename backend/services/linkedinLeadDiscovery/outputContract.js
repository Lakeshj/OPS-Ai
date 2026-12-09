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
  "executionDate",
  "matchedKeywords",
  "matchedPhrases",
  "matchedIntentIds",
  "engagement.likes",
  "engagement.comments",
  "engagement.reposts",
  "candidateOpportunity",
  "qualifiedLead",
  "leadId",
  "serialNo",
  "sheetDisplaySerial",
  "reviewFlag",
  "salesOutputEligible",
  "marketExclusion",
  "relevanceStatus",
  "relevanceReason",
  "buyerIntentEvidence",
  "reviewRequired",
  "requirementFingerprint",
  "duplicateRequirementSuspect",
  "identicalContentRepostSuspect",
  "matchedPhrasesEvidence",
  "geography.businessCountry",
  "geography.projectCountry",
  "geography.authorCountry",
  "geography.marketStatus",
  "geography.locationConfidence",
  "sourceAdapter",
]);

/** Recommended SocialChamps mandatory spreadsheet field mappings (display only). */
const SOCIALCHAMPS_MANDATORY_MAPPINGS = Object.freeze([
  // Tab-local display sequence (independent of registry serialNo). Existing saved
  // workflows keep their mapped path until manually updated.
  { header: "Sr. No.", path: "sheetDisplaySerial", valueFormat: "original", treatAsText: true },
  { header: "Unique ID", path: "leadId", valueFormat: "original", treatAsText: true },
  {
    header: "Execution Date",
    path: "executionDate",
    valueFormat: "date_only",
    datePattern: "YYYY-MM-DD",
    timezone: "Asia/Kolkata",
  },
  {
    header: "Post Date",
    path: "publishedAt",
    valueFormat: "date_only",
    datePattern: "YYYY-MM-DD",
    timezone: "Asia/Kolkata",
  },
  { header: "LinkedIn URL", path: "sourcePostUrl", valueFormat: "original" },
  { header: "Description", path: "content", valueFormat: "original" },
  { header: "Company Name", path: "author.company", valueFormat: "original" },
  {
    header: "Personal LinkedIn Designation",
    path: "author.headline",
    valueFormat: "original",
  },
  { header: "Company Website", path: "company.website", valueFormat: "original" },
  { header: "Email", path: "contact.workEmail", valueFormat: "original" },
  { header: "Contact Number", path: "contact.phone", valueFormat: "original" },
  {
    header: "Segmentation / Industry",
    path: "company.industry",
    valueFormat: "original",
  },
  { header: "Phrases", path: "matchedPhrases", valueFormat: "original" },
]);

module.exports = {
  SHEETS_COMPAT_PATHS,
  LEGACY_COMPAT_PATHS,
  SOCIALCHAMPS_MANDATORY_MAPPINGS,
  SOURCE_PLATFORM: "linkedin",
};
