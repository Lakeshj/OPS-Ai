/**
 * Data Enrichment batch executor (M13.1).
 */

const AppError = require("../../utils/AppError");
const {
  OPERATIONS,
  PROVIDERS,
  ALL_FIELD_IDS,
  DEFAULT_INPUT_MAP,
} = require("./constants");
const { resolveIdentity } = require("./identity");
const { listMissingFields, completenessScore } = require("./missingFields");
const { mergeEnrichment } = require("./merge");
const { getPath, cloneJson } = require("./paths");
const { enrichNative } = require("./providers/opsaiNative");
const { enrichApollo } = require("./providers/apollo");
const { enrichApify } = require("./providers/apify");
const { enrichHunter } = require("./providers/hunter");

const asString = (v) => {
  if (v == null) return null;
  const t = String(v).trim();
  return t || null;
};

const resolveMappedInput = (item, inputMap = {}) => {
  const map = { ...DEFAULT_INPUT_MAP, ...(inputMap || {}) };
  const out = {};
  for (const [key, path] of Object.entries(map)) {
    out[key] = getPath(item, path);
  }
  // Manual / expression overrides already flattened into item when present.
  if (item?._enrichmentInput && typeof item._enrichmentInput === "object") {
    Object.assign(out, item._enrichmentInput);
  }
  return out;
};

const providerSupportsOperation = (providerId, operation) => {
  const p = PROVIDERS[providerId];
  if (!p) return { supported: false, code: "DATA_ENRICHMENT_PROVIDER_UNKNOWN" };
  if (!p.implemented) {
    return {
      supported: false,
      code: `DATA_ENRICHMENT_${String(providerId).toUpperCase()}_NOT_ENABLED`,
      message: p.note,
    };
  }
  const op = String(operation || "");
  if (!OPERATIONS[op]) {
    return {
      supported: false,
      code: "DATA_ENRICHMENT_OPERATION_UNKNOWN",
      message: `Unknown operation "${operation}".`,
    };
  }
  if (providerId === "opsai_native") {
    if (
      op === "find_work_email" ||
      op === "verify_work_email"
    ) {
      return {
        supported: false,
        code: "DATA_ENRICHMENT_OPERATION_UNSUPPORTED",
        message:
          "Find/Verify Work Email requires Apollo or Hunter. OpsAi Native only extracts explicit local content.",
      };
    }
  }
  if (providerId === "apollo") {
    if (op === "verify_work_email") {
      return {
        supported: false,
        code: "DATA_ENRICHMENT_OPERATION_UNSUPPORTED",
        message:
          "Apollo people match returns email_status when an email is present, but dedicated verify-only is not exposed as a separate billable workflow here. Use Find Work Email / Enrich Person.",
      };
    }
  }
  return { supported: true };
};

const runProvider = async (providerId, args) => {
  if (providerId === "opsai_native") return enrichNative(args);
  if (providerId === "apollo") return enrichApollo(args);
  if (providerId === "apify") return enrichApify(args);
  if (providerId === "hunter") return enrichHunter(args);
  throw new AppError(
    `Unknown enrichment provider "${providerId}".`,
    400,
    "DATA_ENRICHMENT_PROVIDER_UNKNOWN"
  );
};

/**
 * Enrich a list of lead JSON objects.
 */
const enrichItems = async ({
  items,
  operation = "enrich_lead",
  provider = "opsai_native",
  selectedFields,
  inputMap,
  enrichMissingOnly = true,
  refreshExisting = false,
  maxLeads = 25,
  maxExternalLookups = 50,
  workspaceId = null,
  credential = null,
  cacheTtlMs,
  allowLive = false,
  fetchImpl = null,
  fixturePerson = null,
  fixtureOrg = null,
  revealPersonalEmails = false,
  revealPhoneNumber = false,
} = {}) => {
  const capability = providerSupportsOperation(provider, operation);
  if (!capability.supported) {
    throw new AppError(
      capability.message || "Operation not supported for this provider.",
      400,
      capability.code || "DATA_ENRICHMENT_OPERATION_UNSUPPORTED"
    );
  }

  const rawItems = Array.isArray(items) ? items : [];
  const limit = Math.min(Math.max(Number(maxLeads) || 25, 1), 100);
  const lookupCap = Math.min(Math.max(Number(maxExternalLookups) || 50, 0), 500);
  const fields =
    Array.isArray(selectedFields) && selectedFields.length
      ? selectedFields.map(String)
      : [...ALL_FIELD_IDS];

  // Operation-scoped field defaults
  let effectiveFields = fields;
  if (operation === "enrich_person") {
    effectiveFields = fields.filter(
      (f) => f.startsWith("author.") || f.startsWith("contact.")
    );
  } else if (operation === "enrich_company") {
    effectiveFields = fields.filter((f) => f.startsWith("company."));
  } else if (operation === "find_work_email") {
    effectiveFields = ["contact.workEmail"];
  } else if (operation === "extract_requirement_details") {
    effectiveFields = fields.filter(
      (f) => f.startsWith("requirement.") || f === "matchedCategories"
    );
  }

  const slice = rawItems.slice(0, limit);
  const outItems = [];
  const report = {
    totalInput: rawItems.length,
    processed: 0,
    enriched: 0,
    skipped: 0,
    unmatched: 0,
    review: 0,
    failed: 0,
    fieldsPopulated: 0,
    providerRequests: 0,
    creditsConsumed: null,
    creditsAvailable: null,
    beforeCompleteness: { filled: 0, total: 0, percent: 0 },
    afterCompleteness: { filled: 0, total: 0, percent: 0 },
    errors: [],
  };

  let beforeFilled = 0;
  let afterFilled = 0;
  const totalFields = effectiveFields.length || ALL_FIELD_IDS.length;

  for (let i = 0; i < slice.length; i += 1) {
    const raw = slice[i];
    const base =
      raw && typeof raw === "object" && raw.json && typeof raw.json === "object"
        ? cloneJson(raw.json)
        : cloneJson(raw || {});
    const pairedItem = raw?.pairedItem;

    const before = completenessScore(base, effectiveFields);
    beforeFilled += before.filled;

    const mapped = resolveMappedInput(base, inputMap);
    const identity = resolveIdentity(mapped, base);

    let missing = enrichMissingOnly
      ? listMissingFields(base, effectiveFields)
      : [...effectiveFields];
    if (refreshExisting) missing = [...effectiveFields];

    const itemStatus = {
      index: i,
      status: "skipped",
      reason: null,
      applied: [],
      identity: {
        person: identity.person,
        company: identity.company,
      },
    };

    if (!missing.length) {
      report.skipped += 1;
      itemStatus.reason = "no_missing_selected_fields";
      const after = completenessScore(base, effectiveFields);
      afterFilled += after.filled;
      outItems.push({
        json: {
          ...base,
          enrichmentStatus: itemStatus.status,
          enrichmentDetail: itemStatus,
        },
        ...(pairedItem != null ? { pairedItem } : {}),
      });
      report.processed += 1;
      continue;
    }

    // Always run OpsAi Native first for requirement fields (free).
    let patch = {};
    let fieldMeta = {};
    try {
      if (
        provider === "opsai_native" ||
        missing.some(
          (f) => f.startsWith("requirement.") || f === "matchedCategories"
        )
      ) {
        const native = enrichNative({ identity, missingFields: missing, item: base });
        patch = { ...patch, ...native.patch };
        fieldMeta = { ...fieldMeta, ...native.fieldMeta };
      }

      if (provider === "apollo") {
        if (report.providerRequests >= lookupCap) {
          itemStatus.status = "skipped";
          itemStatus.reason = "max_external_lookups_reached";
          report.skipped += 1;
        } else {
          const apollo = await enrichApollo({
            identity,
            missingFields: missing.filter((f) => patch[f] == null),
            credential,
            workspaceId,
            cacheTtlMs,
            allowLive,
            fetchImpl,
            fixturePerson,
            fixtureOrg,
            revealPersonalEmails,
            revealPhoneNumber,
          });
          report.providerRequests += apollo.lookups || 0;
          patch = { ...patch, ...apollo.patch };
          fieldMeta = { ...fieldMeta, ...apollo.fieldMeta };
          const statuses = apollo.statuses || [];
          if (statuses.some((s) => s.status === "unmatched")) {
            report.unmatched += 1;
            itemStatus.status = "unmatched";
          }
          if (statuses.some((s) => s.status === "review")) {
            report.review += 1;
            itemStatus.status = "review";
          }
          if (statuses.some((s) => s.status === "ambiguous_or_missing_person_identity" || s.reason === "ambiguous_or_missing_person_identity")) {
            report.review += 1;
            itemStatus.status = "review";
            itemStatus.reason = "ambiguous_person_identity";
          }
        }
      } else if (provider === "apify") {
        await enrichApify();
      } else if (provider === "hunter") {
        await enrichHunter();
      }

      // Ambiguous person with only paid person fields requested → review, no contacts.
      if (
        identity.person.status === "ambiguous" &&
        missing.some((f) => f.startsWith("author.") || f.startsWith("contact."))
      ) {
        for (const key of Object.keys(patch)) {
          if (key.startsWith("contact.")) {
            delete patch[key];
            delete fieldMeta[key];
          }
        }
        if (itemStatus.status === "skipped" || itemStatus.status === "enriched") {
          itemStatus.status = "review";
          itemStatus.reason = "ambiguous_person_identity";
          report.review += 1;
        }
      }

      const merged = mergeEnrichment(base, patch, {
        refreshExisting: refreshExisting === true,
        fieldMeta,
      });
      itemStatus.applied = merged.applied;
      report.fieldsPopulated += merged.applied.length;
      if (merged.applied.length) {
        if (itemStatus.status === "skipped") itemStatus.status = "enriched";
        report.enriched += 1;
      } else if (itemStatus.status === "skipped") {
        itemStatus.reason = itemStatus.reason || "nothing_applied";
        report.skipped += 1;
      }

      const afterItem = merged.item;
      afterItem.enrichmentStatus = itemStatus.status;
      afterItem.enrichmentDetail = itemStatus;
      afterItem._enrichment = {
        ...(afterItem._enrichment || {}),
        provider,
        operation,
        reportAt: new Date().toISOString(),
      };

      const after = completenessScore(afterItem, effectiveFields);
      afterFilled += after.filled;

      outItems.push({
        json: afterItem,
        ...(pairedItem != null ? { pairedItem } : {}),
      });
      report.processed += 1;
    } catch (err) {
      report.failed += 1;
      report.errors.push({
        index: i,
        code: err.code || "DATA_ENRICHMENT_ITEM_FAILED",
        message: err.message || "Enrichment failed for item.",
      });
      // Per-item failure does not abort the batch.
      const after = completenessScore(base, effectiveFields);
      afterFilled += after.filled;
      outItems.push({
        json: {
          ...base,
          enrichmentStatus: "failed",
          enrichmentDetail: {
            index: i,
            status: "failed",
            code: err.code || "DATA_ENRICHMENT_ITEM_FAILED",
            message: err.message,
          },
        },
        ...(pairedItem != null ? { pairedItem } : {}),
      });
      report.processed += 1;
    }
  }

  report.beforeCompleteness = {
    filled: beforeFilled,
    total: slice.length * totalFields,
    percent:
      slice.length && totalFields
        ? Math.round((beforeFilled / (slice.length * totalFields)) * 10000) / 100
        : 0,
  };
  report.afterCompleteness = {
    filled: afterFilled,
    total: slice.length * totalFields,
    percent:
      slice.length && totalFields
        ? Math.round((afterFilled / (slice.length * totalFields)) * 10000) / 100
        : 0,
  };
  report.fieldsStillMissing = Math.max(
    0,
    report.afterCompleteness.total - report.afterCompleteness.filled
  );

  return { items: outItems, report };
};

module.exports = {
  enrichItems,
  providerSupportsOperation,
  resolveMappedInput,
};
