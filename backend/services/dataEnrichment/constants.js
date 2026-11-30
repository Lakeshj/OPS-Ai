/**
 * Data Enrichment Native — operations, fields, providers (M13.1).
 */

const OPERATIONS = Object.freeze({
  enrich_lead: { id: "enrich_lead", label: "Enrich Lead" },
  enrich_person: { id: "enrich_person", label: "Enrich Person" },
  enrich_company: { id: "enrich_company", label: "Enrich Company" },
  find_work_email: { id: "find_work_email", label: "Find Work Email" },
  verify_work_email: { id: "verify_work_email", label: "Verify Work Email" },
  extract_requirement_details: {
    id: "extract_requirement_details",
    label: "Extract Requirement Details",
  },
});

/** Selectable enrichment targets (Sheets-compat paths where applicable). */
const ENRICHMENT_FIELDS = Object.freeze({
  person: Object.freeze([
    {
      id: "author.headline",
      label: "Designation",
      group: "person",
      mayConsumeCredits: true,
    },
    {
      id: "author.company",
      label: "Company Name",
      group: "person",
      mayConsumeCredits: true,
    },
    {
      id: "author.location",
      label: "Location",
      group: "person",
      mayConsumeCredits: true,
    },
  ]),
  company: Object.freeze([
    {
      id: "company.website",
      label: "Company Website",
      group: "company",
      mayConsumeCredits: true,
    },
    {
      id: "company.linkedinUrl",
      label: "Company LinkedIn URL",
      group: "company",
      mayConsumeCredits: true,
    },
    {
      id: "company.industry",
      label: "Industry",
      group: "company",
      mayConsumeCredits: true,
    },
    {
      id: "company.employeeSize",
      label: "Employee Size",
      group: "company",
      mayConsumeCredits: true,
    },
    {
      id: "company.foundedYear",
      label: "Year Established",
      group: "company",
      mayConsumeCredits: true,
    },
    {
      id: "company.annualTurnover",
      label: "Annual Turnover",
      group: "company",
      mayConsumeCredits: true,
      estimated: true,
    },
    {
      id: "company.description",
      label: "Company Description",
      group: "company",
      mayConsumeCredits: true,
    },
  ]),
  contact: Object.freeze([
    {
      id: "contact.workEmail",
      label: "Work Email",
      group: "contact",
      mayConsumeCredits: true,
    },
    {
      id: "contact.phone",
      label: "Public Business Contact Number",
      group: "contact",
      mayConsumeCredits: true,
    },
  ]),
  requirement: Object.freeze([
    {
      id: "matchedCategories",
      label: "Service Required",
      group: "requirement",
      mayConsumeCredits: false,
    },
    {
      id: "requirement.summary",
      label: "Requirement Details",
      group: "requirement",
      mayConsumeCredits: false,
    },
    {
      id: "requirement.budget",
      label: "Budget",
      group: "requirement",
      mayConsumeCredits: false,
    },
    {
      id: "requirement.duration",
      label: "Project Duration",
      group: "requirement",
      mayConsumeCredits: false,
    },
    {
      id: "requirement.commercialModel",
      label: "Commercial Model",
      group: "requirement",
      mayConsumeCredits: false,
    },
  ]),
});

const ALL_FIELD_IDS = Object.freeze([
  ...ENRICHMENT_FIELDS.person.map((f) => f.id),
  ...ENRICHMENT_FIELDS.company.map((f) => f.id),
  ...ENRICHMENT_FIELDS.contact.map((f) => f.id),
  ...ENRICHMENT_FIELDS.requirement.map((f) => f.id),
]);

const PROVIDERS = Object.freeze({
  opsai_native: Object.freeze({
    id: "opsai_native",
    label: "OpsAi Native",
    implemented: true,
    credentialType: null,
    note: "No external enrichment cost. Uses structured input and requirement text only.",
  }),
  apollo: Object.freeze({
    id: "apollo",
    label: "Apollo.ai",
    implemented: true,
    credentialType: "apollo",
    note: "People + Organization Enrichment. Credits charged by Apollo when data is returned. Personal email and mobile reveal disabled by default.",
    endpoints: Object.freeze({
      peopleMatch: "https://api.apollo.io/api/v1/people/match",
      peopleBulkMatch: "https://api.apollo.io/api/v1/people/bulk_match",
      organizationEnrich: "https://api.apollo.io/api/v1/organizations/enrich",
      organizationBulkEnrich:
        "https://api.apollo.io/api/v1/organizations/bulk_enrich",
      usage: "https://api.apollo.io/api/v1/usage_stats/api_usage_stats",
    }),
  }),
  apify: Object.freeze({
    id: "apify",
    label: "Apify",
    implemented: false,
    credentialType: "apify",
    note: "Profile/company Actors (e.g. scrapeforge profile-detail) use separate pay-per-event pricing from post-search. Capability-gated until an approved Actor contract is enabled.",
  }),
  hunter: Object.freeze({
    id: "hunter",
    label: "Hunter.io",
    implemented: false,
    credentialType: "hunter",
    note: "Professional email finder/verifier. Credential type registered; live adapter capability-gated pending approved live verification.",
  }),
});

const DEFAULT_INPUT_MAP = Object.freeze({
  fullName: "author.name",
  linkedinProfileUrl: "author.profileUrl",
  companyName: "author.company",
  companyWebsite: "company.website",
  companyLinkedInUrl: "company.linkedinUrl",
  workEmail: "contact.workEmail",
  sourcePostUrl: "sourcePostUrl",
  requirementContent: "content",
});

module.exports = {
  OPERATIONS,
  ENRICHMENT_FIELDS,
  ALL_FIELD_IDS,
  PROVIDERS,
  DEFAULT_INPUT_MAP,
};
