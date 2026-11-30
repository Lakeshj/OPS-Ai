/**
 * Data Enrichment output contract — Sheets-compat 20 paths + provenance (M13.1).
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

const SOURCE_PLATFORM_PRESERVE = true;

module.exports = {
  SHEETS_COMPAT_PATHS,
  SOURCE_PLATFORM_PRESERVE,
};
