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

/**
 * Provider priority (M13.2.1):
 * 1. opsai_native — free local (default)
 * 2. apify — primary external
 * 3. apollo / hunter — optional paid alternatives (retained until live/commercial decision)
 * Never auto-switch between providers.
 */
const PROVIDERS = Object.freeze({
  opsai_native: Object.freeze({
    id: "opsai_native",
    label: "OpsAi Native",
    role: "default_free",
    priority: 1,
    implemented: true,
    credentialType: null,
    pricingModel: "free_local",
    note: "Default. Free local extraction from structured input and requirement text. No external credits.",
  }),
  apify: Object.freeze({
    id: "apify",
    label: "Apify",
    role: "primary_external",
    priority: 2,
    implemented: true,
    credentialType: "apify",
    pricingModel: "pay_per_event_shared_allowance",
    note: "Primary external enrichment. Profile: scrapeforge profile-detail (basic $0.003 / full $0.005 + start, verified). Company: andrew_babo/linkedin-company (approx per-result; Actor API omitted fixed list prices). Shares monthly Apify allowance with LinkedIn/Meta/X discovery. No LinkedIn cookies.",
  }),
  apollo: Object.freeze({
    id: "apollo",
    label: "Apollo.ai",
    role: "optional_premium",
    priority: 3,
    implemented: true,
    credentialType: "apollo",
    pricingModel: "provider_credits",
    note: "Optional premium. People + Organization Enrichment. Credits charged by Apollo when data is returned — exact per-field cost depends on your Apollo plan (not compared here). Personal email and mobile reveal disabled by default.",
    endpoints: Object.freeze({
      peopleMatch: "https://api.apollo.io/api/v1/people/match",
      peopleBulkMatch: "https://api.apollo.io/api/v1/people/bulk_match",
      organizationEnrich: "https://api.apollo.io/api/v1/organizations/enrich",
      organizationBulkEnrich:
        "https://api.apollo.io/api/v1/organizations/bulk_enrich",
      usage: "https://api.apollo.io/api/v1/usage_stats/api_usage_stats",
    }),
  }),
  hunter: Object.freeze({
    id: "hunter",
    label: "Hunter.io",
    role: "optional_email",
    priority: 4,
    implemented: true,
    credentialType: "hunter",
    pricingModel: "provider_credits",
    note: "Optional professional email. Finder (GET /v2/email-finder) and verifier (GET /v2/email-verifier). Uses Hunter search/verification credits per your plan. Never invents addresses as confirmed.",
  }),
});

/** Display order for catalog / inspector (Native → Apify → optional). */
const PROVIDER_ORDER = Object.freeze([
  "opsai_native",
  "apify",
  "apollo",
  "hunter",
]);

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
  PROVIDER_ORDER,
  DEFAULT_INPUT_MAP,
};
