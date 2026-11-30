/**
 * Data Enrichment Native node (M13.1 / M13.2).
 * Independent of LinkedIn / Meta / X Lead Discovery executors.
 */

const AppError = require("../utils/AppError");
const {
  OPERATIONS,
  PROVIDERS,
  PROVIDER_ORDER,
  ENRICHMENT_FIELDS,
  ALL_FIELD_IDS,
  DEFAULT_INPUT_MAP,
} = require("./dataEnrichment/constants");
const { SHEETS_COMPAT_PATHS } = require("./dataEnrichment/outputContract");
const { enrichItems, providerSupportsOperation } = require("./dataEnrichment/execute");
const { annotateFieldsForProvider } = require("./dataEnrichment/fieldCapabilities");
const { extractApiKey, testApolloConnection } = require("./dataEnrichment/providers/apollo");
const {
  extractToken: extractApifyToken,
  prepareApifyEntitlement,
  PROFILE_ACTOR,
  COMPANY_ACTOR,
} = require("./dataEnrichment/providers/apify");
const {
  extractApiKey: extractHunterKey,
  testHunterConnection,
} = require("./dataEnrichment/providers/hunter");

const SECRET_KEY_RE =
  /(access[_-]?token|api[_-]?token|api[_-]?key|refresh[_-]?token|client[_-]?secret|cookie|authorization|^password$|^secret$|^token$)/i;

const stripSecretKeys = (value) => {
  if (Array.isArray(value)) return value.map(stripSecretKeys);
  if (!value || typeof value !== "object") return value;
  const next = {};
  for (const [key, nested] of Object.entries(value)) {
    if (SECRET_KEY_RE.test(key)) continue;
    next[key] = stripSecretKeys(nested);
  }
  return next;
};

const sanitizeDataEnrichmentNodeData = (data) => {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const next = stripSecretKeys(data);
  if (next.operation != null) next.operation = String(next.operation).trim();
  if (next.dataProvider != null) next.dataProvider = String(next.dataProvider).trim();
  if (Array.isArray(next.selectedFields)) {
    next.selectedFields = next.selectedFields.map(String).filter(Boolean);
  }
  if (next.inputMap && typeof next.inputMap === "object") {
    const cleaned = {};
    for (const [k, v] of Object.entries(next.inputMap)) {
      cleaned[k] = String(v || "").trim();
    }
    next.inputMap = cleaned;
  }
  next.enrichMissingOnly = next.enrichMissingOnly !== false;
  next.refreshExisting = next.refreshExisting === true;
  next.revealPersonalEmails = next.revealPersonalEmails === true;
  next.revealPhoneNumber = next.revealPhoneNumber === true;
  if (next.maxLeads != null) {
    const n = Number(next.maxLeads);
    next.maxLeads = Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 1), 100) : 25;
  }
  if (next.maxExternalLookups != null) {
    const n = Number(next.maxExternalLookups);
    next.maxExternalLookups = Number.isFinite(n)
      ? Math.min(Math.max(Math.floor(n), 0), 500)
      : 50;
  }
  if (next.cacheTtlHours != null) {
    const n = Number(next.cacheTtlHours);
    next.cacheTtlHours = Number.isFinite(n)
      ? Math.min(Math.max(n, 1), 24 * 30)
      : 168;
  }
  const depth = String(next.profileDepth || "basic").toLowerCase();
  next.profileDepth = depth === "full" ? "full" : "basic";
  const mode = String(next.apifyBillingMode || "free").toLowerCase();
  next.apifyBillingMode = mode === "paid" ? "paid" : "free";
  for (const key of [
    "apolloCredentialId",
    "hunterCredentialId",
    "apifyCredentialId",
  ]) {
    if (next[key] != null) next[key] = String(next[key]).trim();
  }
  return next;
};

const getDataEnrichmentCatalog = (providerId = null) => {
  const providers = PROVIDER_ORDER.map((id) => PROVIDERS[id]).filter(Boolean).map((p) => {
    const ops = Object.keys(OPERATIONS).map((opId) => {
      const cap = providerSupportsOperation(p.id, opId);
      return {
        id: opId,
        label: OPERATIONS[opId].label,
        supported: Boolean(cap.supported),
        reason: cap.supported ? null : cap.message || cap.code,
      };
    });
    return {
      id: p.id,
      label: p.label,
      role: p.role || null,
      priority: p.priority || null,
      pricingModel: p.pricingModel || null,
      implemented: p.implemented,
      credentialType: p.credentialType,
      note: p.note,
      operations: ops,
      endpoints: p.endpoints || null,
    };
  });

  const activeProvider = providerId || "opsai_native";
  const annotatedFields = annotateFieldsForProvider(
    ENRICHMENT_FIELDS,
    activeProvider
  );

  return {
    nodeType: "dataEnrichment",
    label: "Data Enrichment",
    category: "Lead Generation",
    operations: Object.values(OPERATIONS),
    providers,
    fields: annotatedFields,
    fieldsByProvider: {
      opsai_native: annotateFieldsForProvider(ENRICHMENT_FIELDS, "opsai_native"),
      apollo: annotateFieldsForProvider(ENRICHMENT_FIELDS, "apollo"),
      apify: annotateFieldsForProvider(ENRICHMENT_FIELDS, "apify"),
      hunter: annotateFieldsForProvider(ENRICHMENT_FIELDS, "hunter"),
    },
    allFieldIds: ALL_FIELD_IDS,
    defaultInputMap: DEFAULT_INPUT_MAP,
    sheetsCompatPaths: SHEETS_COMPAT_PATHS,
    apifyActors: {
      profile: {
        id: PROFILE_ACTOR.id,
        url: PROFILE_ACTOR.url,
        build: PROFILE_ACTOR.verifiedBuild,
        pricing: PROFILE_ACTOR.events,
        pricingModel: PROFILE_ACTOR.pricingModel,
      },
      company: {
        id: COMPANY_ACTOR.id,
        url: COMPANY_ACTOR.url,
        build: COMPANY_ACTOR.verifiedBuild,
        approxPerCompanyUsd: COMPANY_ACTOR.approxPerCompanyUsd,
        pricingModel: COMPANY_ACTOR.pricingModel,
        note: COMPANY_ACTOR.note,
      },
    },
    defaults: {
      enrichMissingOnly: true,
      refreshExisting: false,
      revealPersonalEmails: false,
      revealPhoneNumber: false,
      maxLeads: 25,
      maxExternalLookups: 50,
      cacheTtlHours: 168,
      profileDepth: "basic",
      apifyBillingMode: "free",
    },
    notes: [
      "Independent of LinkedIn / Meta / X Lead Discovery executors.",
      "Default provider: OpsAi Native (free local). Apify is primary external; Apollo and Hunter are optional paid alternatives — never auto-switched.",
      "Default: Enrich Missing Fields Only — never overwrite nonempty values with null.",
      "Local extraction runs before external lookups; durable cache reused; basic Apify profile depth by default.",
      "Apify Free/Paid shares one monthly allowance with LinkedIn, Meta and X discovery.",
      "maxTotalChargeUsd is a per-run Actor charge cap, not a monthly spending cap.",
      "Free-mode cross-process spending protection is best-effort via shared allowance + per-run caps; concurrent PM2 workers are not strictly serialized.",
      "company.annualTurnover is populated only from genuine revenue/turnover fields — never from funding/raised capital. Apollo revenue is marked estimated.",
      "Selecting all fields does not guarantee all data will be returned.",
      "Do not claim one paid provider is cheaper without verified plan pricing.",
      "Google Sheets Read Rows → Data Enrichment → Append or Update is supported.",
    ],
    providerPriority: {
      default: "opsai_native",
      primaryExternal: "apify",
      optional: ["apollo", "hunter"],
      autoSwitch: false,
    },
  };
};

const loadCredentialSecret = async (credentialId, workspaceId, context) => {
  if (!credentialId) return null;
  if (context?.credentialSecrets?.[credentialId]) {
    return {
      id: credentialId,
      secret: context.credentialSecrets[credentialId],
    };
  }
  if (typeof context?.loadCredential === "function") {
    return context.loadCredential(credentialId, workspaceId);
  }
  try {
    const credentials = require("../modules/workflows/credentials.service");
    return await credentials.getForWorkspace(credentialId, workspaceId);
  } catch {
    return null;
  }
};

const executeDataEnrichmentNode = async (node, context = {}) => {
  const data = sanitizeDataEnrichmentNodeData(node?.data || {});
  const operation = data.operation || "enrich_lead";
  const provider = data.dataProvider || "opsai_native";
  const itemsIn = Array.isArray(context.items) ? context.items : [];

  const capability = providerSupportsOperation(provider, operation);
  if (!capability.supported) {
    throw new AppError(
      capability.message || "Unsupported enrichment operation for provider.",
      400,
      capability.code || "DATA_ENRICHMENT_OPERATION_UNSUPPORTED"
    );
  }

  let credential = null;
  let remainingChargeUsd = null;

  if (provider === "apollo") {
    credential = await loadCredentialSecret(
      data.apolloCredentialId,
      context.workspaceId,
      context
    );
    if (
      context.allowLive === true &&
      !extractApiKey(credential) &&
      !context.fixturePerson &&
      !context.fixtureOrg
    ) {
      throw new AppError(
        "Select an Apollo credential before running live Apollo enrichment.",
        400,
        "DATA_ENRICHMENT_APOLLO_CREDENTIAL_REQUIRED"
      );
    }
  } else if (provider === "apify") {
    credential = await loadCredentialSecret(
      data.apifyCredentialId,
      context.workspaceId,
      context
    );
    const hasFixtures = Boolean(context.fixtureProfile || context.fixtureCompany);
    if (
      context.allowLive === true &&
      !extractApifyToken(credential) &&
      !hasFixtures
    ) {
      throw new AppError(
        "Select an Apify credential before running live Apify enrichment.",
        400,
        "DATA_ENRICHMENT_APIFY_CREDENTIAL_REQUIRED"
      );
    }
    if (
      context.allowLive === true &&
      extractApifyToken(credential) &&
      !hasFixtures &&
      context.skipApifyBillingGate !== true
    ) {
      const { gate } = await prepareApifyEntitlement({
        credential,
        billingMode: data.apifyBillingMode || "free",
        fetchImpl: context.fetchImpl || null,
      });
      remainingChargeUsd =
        gate.maxTotalChargeUsd != null ? Number(gate.maxTotalChargeUsd) : null;
    }
    if (context.remainingChargeUsd != null) {
      remainingChargeUsd = Number(context.remainingChargeUsd);
    }
  } else if (provider === "hunter") {
    credential = await loadCredentialSecret(
      data.hunterCredentialId,
      context.workspaceId,
      context
    );
    if (
      context.allowLive === true &&
      !extractHunterKey(credential) &&
      !context.fixtureFinder &&
      !context.fixtureVerifier
    ) {
      throw new AppError(
        "Select a Hunter credential before running live Hunter enrichment.",
        400,
        "DATA_ENRICHMENT_HUNTER_CREDENTIAL_REQUIRED"
      );
    }
  }

  const result = await enrichItems({
    items: itemsIn,
    operation,
    provider,
    selectedFields: data.selectedFields,
    inputMap: data.inputMap,
    enrichMissingOnly: data.enrichMissingOnly !== false,
    refreshExisting: data.refreshExisting === true,
    maxLeads: data.maxLeads,
    maxExternalLookups: data.maxExternalLookups,
    workspaceId: context.workspaceId,
    credential,
    cacheTtlMs: Math.round((Number(data.cacheTtlHours) || 168) * 3600 * 1000),
    allowLive: context.allowLive === true,
    fetchImpl: context.fetchImpl || null,
    fixturePerson: context.fixturePerson || null,
    fixtureOrg: context.fixtureOrg || null,
    fixtureProfile: context.fixtureProfile || null,
    fixtureCompany: context.fixtureCompany || null,
    fixtureFinder: context.fixtureFinder || null,
    fixtureVerifier: context.fixtureVerifier || null,
    revealPersonalEmails: data.revealPersonalEmails === true,
    revealPhoneNumber: data.revealPhoneNumber === true,
    profileDepth: data.profileDepth || "basic",
    billingMode: data.apifyBillingMode || "free",
    remainingChargeUsd,
    signal: context.signal || null,
  });

  const report = stripSecretKeys(result.report);
  return {
    items: result.items,
    meta: {
      provider: "data_enrichment",
      dataProvider: provider,
      operation,
      report,
      message: `Enriched ${report.enriched}/${report.processed} records (${report.beforeCompleteness.percent}% → ${report.afterCompleteness.percent}% selected-field completeness).`,
    },
  };
};

module.exports = {
  executeDataEnrichmentNode,
  sanitizeDataEnrichmentNodeData,
  getDataEnrichmentCatalog,
  testApolloConnection,
  testHunterConnection,
  OPERATIONS,
  PROVIDERS,
  SHEETS_COMPAT_PATHS,
};
