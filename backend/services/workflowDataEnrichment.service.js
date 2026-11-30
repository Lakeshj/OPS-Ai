/**
 * Data Enrichment Native node (M13.1).
 * Independent of LinkedIn / Meta / X Lead Discovery executors.
 */

const AppError = require("../utils/AppError");
const {
  OPERATIONS,
  PROVIDERS,
  ENRICHMENT_FIELDS,
  ALL_FIELD_IDS,
  DEFAULT_INPUT_MAP,
} = require("./dataEnrichment/constants");
const { SHEETS_COMPAT_PATHS } = require("./dataEnrichment/outputContract");
const { enrichItems, providerSupportsOperation } = require("./dataEnrichment/execute");
const { extractApiKey, testApolloConnection } = require("./dataEnrichment/providers/apollo");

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
  for (const key of [
    "apolloCredentialId",
    "hunterCredentialId",
    "apifyCredentialId",
  ]) {
    if (next[key] != null) next[key] = String(next[key]).trim();
  }
  return next;
};

const getDataEnrichmentCatalog = () => {
  const providers = Object.values(PROVIDERS).map((p) => {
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
      implemented: p.implemented,
      credentialType: p.credentialType,
      note: p.note,
      operations: ops,
      endpoints: p.endpoints || null,
    };
  });

  return {
    nodeType: "dataEnrichment",
    label: "Data Enrichment",
    category: "Lead Generation",
    operations: Object.values(OPERATIONS),
    providers,
    fields: ENRICHMENT_FIELDS,
    allFieldIds: ALL_FIELD_IDS,
    defaultInputMap: DEFAULT_INPUT_MAP,
    sheetsCompatPaths: SHEETS_COMPAT_PATHS,
    defaults: {
      enrichMissingOnly: true,
      refreshExisting: false,
      revealPersonalEmails: false,
      revealPhoneNumber: false,
      maxLeads: 25,
      maxExternalLookups: 50,
      cacheTtlHours: 168,
    },
    notes: [
      "Independent of LinkedIn / Meta / X Lead Discovery executors.",
      "Default: Enrich Missing Fields Only — never overwrite nonempty values with null.",
      "Apollo personal email and mobile phone reveal disabled by default.",
      "Company annual turnover from Apollo is marked estimated, not confirmed.",
      "Apify and Hunter adapters are capability-gated until approved live enablement.",
      "Google Sheets Read Rows → Data Enrichment → Append or Update is supported.",
    ],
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
    revealPersonalEmails: data.revealPersonalEmails === true,
    revealPhoneNumber: data.revealPhoneNumber === true,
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
  OPERATIONS,
  PROVIDERS,
  SHEETS_COMPAT_PATHS,
};
