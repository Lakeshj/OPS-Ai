/**
 * Data Enrichment batch executor (M13.1 / M13.2).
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
const { fieldCapability } = require("./fieldCapabilities");
const { createApifyLookupSession } = require("./apifyBatch");

const resolveMappedInput = (item, inputMap = {}) => {
  const map = { ...DEFAULT_INPUT_MAP, ...(inputMap || {}) };
  const out = {};
  for (const [key, path] of Object.entries(map)) {
    out[key] = getPath(item, path);
  }
  if (item?._enrichmentInput && typeof item._enrichmentInput === "object") {
    Object.assign(out, item._enrichmentInput);
  }
  return out;
};

/**
 * Skip paid Apify enrichment for confirmed non-sales rows.
 * Uncertain / potential / qualified opportunities remain enrichable for review.
 */
const shouldSkipPaidEnrichment = (base) => {
  if (!base || typeof base !== "object") return false;
  if (base.salesOutputEligible === false) return true;
  if (base.marketExclusion?.exclude === true) return true;
  const cls = String(
    base._relevance?.classification || base.opportunityClass || ""
  ).toLowerCase();
  if (
    cls === "recruitment" ||
    cls === "seller_promo" ||
    cls === "informational" ||
    cls === "irrelevant"
  ) {
    return true;
  }
  return false;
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
    if (op === "find_work_email" || op === "verify_work_email") {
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
  if (providerId === "apify") {
    if (op === "find_work_email" || op === "verify_work_email") {
      return {
        supported: false,
        code: "DATA_ENRICHMENT_OPERATION_UNSUPPORTED",
        message:
          "Apify enrichment covers public profile/company data only. Use Hunter or Apollo for work email.",
      };
    }
  }
  if (providerId === "hunter") {
    if (
      op === "enrich_person" ||
      op === "enrich_company" ||
      op === "extract_requirement_details"
    ) {
      return {
        supported: false,
        code: "DATA_ENRICHMENT_OPERATION_UNSUPPORTED",
        message:
          "Hunter supports Find Work Email, Verify Work Email, and professional email within Enrich Lead.",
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
  fixtureProfile = null,
  fixtureCompany = null,
  fixtureFinder = null,
  fixtureVerifier = null,
  revealPersonalEmails = false,
  revealPhoneNumber = false,
  profileDepth = "basic",
  billingMode = "free",
  remainingChargeUsd = null,
  signal = null,
  onDiag = null,
  onProgress = null,
} = {}) => {
  const diag = typeof onDiag === "function" ? onDiag : () => {};
  const enrichStartedAt = Date.now();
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
  // Mutually exclusive: refresh wins only when explicitly set; else missing-only.
  const useRefresh = refreshExisting === true;
  const useMissingOnly = useRefresh ? false : enrichMissingOnly !== false;
  const fields =
    Array.isArray(selectedFields) && selectedFields.length
      ? selectedFields.map(String)
      : [...ALL_FIELD_IDS];

  let effectiveFields = fields;
  if (operation === "enrich_person") {
    effectiveFields = fields.filter(
      (f) => f.startsWith("author.") || f.startsWith("contact.")
    );
  } else if (operation === "enrich_company") {
    effectiveFields = fields.filter((f) => f.startsWith("company."));
  } else if (operation === "find_work_email" || operation === "verify_work_email") {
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
    enrichedFull: 0,
    enrichedPartial: 0,
    skipped: 0,
    unmatched: 0,
    localFieldsApplied: 0,
    externalFieldsApplied: 0,
    nativeFieldsExtracted: 0,
    externalRequestsAvoided: 0,
    cacheFieldsReused: 0,
    preservedExistingFields: 0,
    rejectedMismatchedFields: 0,
    review: 0,
    failed: 0,
    notProcessed: 0,
    outputCount: 0,
    fieldsPopulated: 0,
    providerRequests: 0,
    estimatedChargeUsd: 0,
    creditsConsumed: null,
    creditsAvailable: null,
    marketExcluded: 0,
    beforeCompleteness: { filled: 0, total: 0, percent: 0 },
    afterCompleteness: { filled: 0, total: 0, percent: 0 },
    errors: [],
  };
  diag("input_count", { inputCount: rawItems.length, maxLeads: limit });

  let beforeFilled = 0;
  let afterFilled = 0;
  const totalFields = effectiveFields.length || ALL_FIELD_IDS.length;
  let budgetRemaining =
    remainingChargeUsd != null && Number.isFinite(Number(remainingChargeUsd))
      ? Number(remainingChargeUsd)
      : null;

  // Apify: batch-prefetch unique identities (reduces Actor runs vs one-per-lead).
  let apifySession = null;
  if (provider === "apify") {
    apifySession = createApifyLookupSession({
      credential,
      workspaceId,
      cacheTtlMs,
      allowLive,
      fetchImpl,
      profileDepth,
      remainingChargeUsd: budgetRemaining,
      signal,
    });
    const profileUrls = [];
    const companyKeys = [];
    let skippedPaidEnrichment = 0;
    for (let pi = 0; pi < slice.length; pi += 1) {
      const raw = slice[pi];
      const base =
        raw && typeof raw === "object" && raw.json && typeof raw.json === "object"
          ? cloneJson(raw.json)
          : cloneJson(raw || {});
      if (shouldSkipPaidEnrichment(base)) {
        skippedPaidEnrichment += 1;
        continue;
      }
      const mapped = resolveMappedInput(base, inputMap);
      const identity = resolveIdentity(mapped, base);
      let missing = useMissingOnly
        ? listMissingFields(base, effectiveFields)
        : [...effectiveFields];
      if (useRefresh) missing = [...effectiveFields];
      missing = missing.filter((f) => fieldCapability(provider, f).supported);
      const needsPerson = missing.some((f) =>
        /^(author\.(name|headline|company|location|profileUrl)|company\.linkedinUrl)$/.test(
          f
        )
      );
      const needsCompany = missing.some(
        (f) =>
          f.startsWith("company.") ||
          f === "contact.phone" ||
          f === "author.company"
      );
      if (needsPerson && identity.personLinkedInUrl) {
        profileUrls.push(identity.personLinkedInUrl);
      }
      if (needsCompany) {
        const ck =
          identity.companyLinkedInUrl ||
          identity.domain ||
          identity.companyWebsite ||
          "";
        if (ck) companyKeys.push(ck);
      }
    }
    if (skippedPaidEnrichment) {
      report.externalRequestsAvoided += skippedPaidEnrichment;
      diag("skip_paid_enrichment", {
        skippedPaidEnrichment,
        reason:
          "Confirmed non-sales / recruitment / excluded-market rows skip Apify profile/company Actors",
      });
    }
    diag("progress", {
      stage: "prefetch_profiles",
      processed: 0,
      remaining: slice.length,
      enriched: 0,
      skipped: 0,
      failed: 0,
    });
    let prefP = {
      actorRuns: 0,
      urlsRequested: profileUrls.length,
      urlsNeedingFetch: 0,
      urlsCached: 0,
      lastRun: null,
    };
    try {
      prefP = await apifySession.prefetchProfiles(profileUrls);
    } catch (err) {
      // Optional profile prefetch must not terminate the enrichment node.
      if (
        err?.code === "DATA_ENRICHMENT_CANCELLED" ||
        err?.code === "DATA_ENRICHMENT_APIFY_CANCELLED" ||
        err?.code === "DATA_ENRICHMENT_APIFY_CREDENTIAL_REQUIRED"
      ) {
        throw err;
      }
      report.errors.push({
        stage: "prefetch_profiles",
        code: err?.code || "DATA_ENRICHMENT_APIFY_RUN_FAILED",
        message: err?.message || "profile_prefetch_failed",
      });
      prefP = {
        ...prefP,
        lastRun: {
          actorFailed: true,
          failureReason: err?.message || "profile_prefetch_failed",
        },
      };
    }
    // Harvest company LinkedIn URLs newly available from cached profiles so
    // firmographics can batch before per-item processing (avoids unresolved→no lookup).
    const { pickCurrentCompany } = require("./providers/apify");
    const harvestedCompanyKeys = [];
    for (const url of profileUrls) {
      try {
        const profile = await apifySession.getProfile(url);
        const cur = pickCurrentCompany(profile || {});
        if (cur?.companyUrl) harvestedCompanyKeys.push(cur.companyUrl);
      } catch {
        /* ignore harvest errors */
      }
    }
    const allCompanyKeys = [...companyKeys, ...harvestedCompanyKeys];
    diag("progress", {
      stage: "prefetch_companies",
      processed: 0,
      remaining: slice.length,
      enriched: 0,
      skipped: 0,
      failed: 0,
    });
    let prefC = {
      actorRuns: 0,
      urlsRequested: allCompanyKeys.length,
      urlsNeedingFetch: 0,
      urlsCached: 0,
      lastRun: null,
    };
    try {
      prefC = await apifySession.prefetchCompanies(allCompanyKeys);
    } catch (err) {
      if (
        err?.code === "DATA_ENRICHMENT_CANCELLED" ||
        err?.code === "DATA_ENRICHMENT_APIFY_CANCELLED" ||
        err?.code === "DATA_ENRICHMENT_APIFY_CREDENTIAL_REQUIRED"
      ) {
        throw err;
      }
      report.errors.push({
        stage: "prefetch_companies",
        code: err?.code || "DATA_ENRICHMENT_APIFY_RUN_FAILED",
        message: err?.message || "company_prefetch_failed",
      });
      prefC = {
        ...prefC,
        lastRun: {
          actorFailed: true,
          emptyDataset: true,
          failureReason: err?.message || "company_prefetch_failed",
          failureHint:
            "Optional company enrichment failed. Incoming leads preserved.",
        },
      };
    }
    report.providerRequests +=
      Number(prefP.actorRuns || 0) + Number(prefC.actorRuns || 0);
    if (apifySession.stats().estimatedChargeUsd) {
      report.estimatedChargeUsd += apifySession.stats().estimatedChargeUsd;
      if (budgetRemaining != null) {
        budgetRemaining = apifySession.stats().remainingChargeUsd;
      }
    }
    const companySoftFailed =
      prefC.lastRun?.actorFailed === true ||
      prefC.lastRun?.emptyDataset === true;
    if (companySoftFailed) {
      report.companyEnrichmentSoftFailed = true;
      report.companyEnrichmentFailureReason =
        prefC.lastRun?.failureReason ||
        prefC.lastRun?.failureHint ||
        "company_actor_unavailable";
    }
    diag("batch_prefetch", {
      profileActorRuns: prefP.actorRuns || 0,
      companyActorRuns: prefC.actorRuns || 0,
      profileUrls: prefP.urlsRequested || 0,
      companyKeys: prefC.urlsRequested || 0,
      harvestedCompanyKeys: harvestedCompanyKeys.length,
      cacheHits: apifySession.stats().cacheHits || 0,
      profileActorRunId: prefP.lastRun?.actorRunId || null,
      profileDatasetId: prefP.lastRun?.datasetId || null,
      profileDatasetItemCount: prefP.lastRun?.itemCount ?? null,
      profileMatchedCount: prefP.lastRun?.matchedCount ?? null,
      profileIncompleteBatch: prefP.lastRun?.incompleteBatch === true,
      profileSampleKeys: prefP.lastRun?.sampleKeys || [],
      companyActorRunId: prefC.lastRun?.actorRunId || null,
      companyDatasetId: prefC.lastRun?.datasetId || null,
      companyDatasetItemCount: prefC.lastRun?.itemCount ?? null,
      companyMatchedCount: prefC.lastRun?.matchedCount ?? null,
      companyActorFailed: prefC.lastRun?.actorFailed === true,
      companyFailureReason: prefC.lastRun?.failureReason || null,
      companyFailureHint: prefC.lastRun?.failureHint || null,
      companySampleKeys: prefC.lastRun?.sampleKeys || [],
    });
  }

  for (let i = 0; i < slice.length; i += 1) {
    if (signal?.aborted) {
      throw new AppError(
        "Data Enrichment cancelled.",
        499,
        "DATA_ENRICHMENT_CANCELLED"
      );
    }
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

    let missing = useMissingOnly
      ? listMissingFields(base, effectiveFields)
      : [...effectiveFields];
    if (useRefresh) missing = [...effectiveFields];
    // Verify always targets the existing work email even when already populated.
    if (operation === "verify_work_email") {
      missing = ["contact.workEmail"];
    }
    // Keep local/native-capable fields; drop provider-unsupported for external lookup.
    // M13.2.12: native Stage 1 fields always eligible regardless of selected provider.
    const nativeCapable = missing.filter(
      (f) => fieldCapability("opsai_native", f).supported
    );
    const providerCapable = missing.filter(
      (f) => fieldCapability(provider, f).supported
    );
    missing = [...new Set([...nativeCapable, ...providerCapable])];
    diag("missing_fields", {
      index: i,
      // Before-enrichment selected/provider-capable missing fields (not post-merge).
      missingFieldCount: missing.length,
      timing: "before_enrichment",
      selectedFieldCount: effectiveFields.length,
      personStatus: identity.person?.status,
      companyStatus: identity.company?.status,
      companyResolvedKey: Boolean(
        identity.companyLinkedInUrl || identity.domain || identity.companyWebsite
      ),
    });
    diag("progress", {
      stage: "enriching",
      index: i,
      processed: report.processed,
      remaining: Math.max(0, slice.length - i),
      enriched: report.enriched,
      skipped: report.skipped,
      unmatched: report.unmatched,
      failed: report.failed,
      inputCount: slice.length,
    });
    if (typeof onProgress === "function") {
      try {
        await onProgress({
          stage: "enriching",
          index: i,
          processed: report.processed,
          remaining: Math.max(0, slice.length - i),
          enriched: report.enriched,
          skipped: report.skipped,
          unmatched: report.unmatched,
          failed: report.failed,
          inputCount: slice.length,
          percent:
            slice.length > 0
              ? Math.round((report.processed / slice.length) * 100)
              : 0,
        });
      } catch {
        /* non-fatal */
      }
    }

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
      const priorMeta =
        base._meta && typeof base._meta === "object" ? base._meta : null;
      outItems.push({
        json: {
          ...base,
          enrichmentStatus: itemStatus.status,
          enrichmentDetail: itemStatus,
          _meta: {
            ...(priorMeta || {}),
            provider: "data_enrichment",
            sourceProvider:
              priorMeta?.provider && priorMeta.provider !== "data_enrichment"
                ? priorMeta.provider
                : priorMeta?.sourceProvider || null,
          },
        },
        ...(pairedItem != null ? { pairedItem } : {}),
      });
      report.processed += 1;
      continue;
    }

    let patch = {};
    let fieldMeta = {};
    /** @type {Array<{kind?: string, status?: string, reason?: string}>} */
    let providerStatuses = [];
    try {
      // Stage 1 — always run native post extraction for native-capable missing fields
      // before cache/external lookups (no paid requests).
      const nativeMissing = missing.filter(
        (f) => fieldCapability("opsai_native", f).supported
      );
      let nativeExtractedCount = 0;
      if (nativeMissing.length) {
        const native = enrichNative({
          identity,
          missingFields: nativeMissing,
          item: base,
        });
        patch = { ...patch, ...native.patch };
        fieldMeta = { ...fieldMeta, ...native.fieldMeta };
        nativeExtractedCount = Object.keys(native.patch || {}).length;
        report.nativeFieldsExtracted =
          (report.nativeFieldsExtracted || 0) + nativeExtractedCount;
        itemStatus.nativeFieldsExtracted = nativeExtractedCount;
        itemStatus.nativeExtractedPaths = Object.keys(native.patch || {});
      }

      const remainingMissing = missing.filter((f) => patch[f] == null);
      itemStatus.externalRequestsAvoided = Math.max(
        0,
        nativeMissing.filter((f) => patch[f] != null).length
      );
      report.externalRequestsAvoided =
        (report.externalRequestsAvoided || 0) +
        (itemStatus.externalRequestsAvoided || 0);

      if (provider === "apollo") {
        if (report.providerRequests >= lookupCap) {
          itemStatus.status = "skipped";
          itemStatus.reason = "max_external_lookups_reached";
          report.skipped += 1;
        } else {
          const apollo = await enrichApollo({
            identity,
            missingFields: remainingMissing,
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
          providerStatuses = statuses;
          if (statuses.some((s) => s.status === "unmatched")) {
            report.unmatched += 1;
            itemStatus.status = "unmatched";
          }
          if (statuses.some((s) => s.status === "review")) {
            report.review += 1;
            itemStatus.status = "review";
          }
          if (
            statuses.some(
              (s) =>
                s.status === "ambiguous_or_missing_person_identity" ||
                s.reason === "ambiguous_or_missing_person_identity"
            )
          ) {
            report.review += 1;
            itemStatus.status = "review";
            itemStatus.reason = "ambiguous_person_identity";
          }
        }
      } else if (provider === "apify") {
        if (shouldSkipPaidEnrichment(base)) {
          itemStatus.reason = "skip_paid_enrichment_non_sales";
          report.externalRequestsAvoided =
            (report.externalRequestsAvoided || 0) + 1;
        } else if (report.providerRequests >= lookupCap) {
          itemStatus.status = "skipped";
          itemStatus.reason = "max_external_lookups_reached";
          report.skipped += 1;
        } else {
          const apify = await enrichApify({
            identity,
            missingFields: remainingMissing.filter(
              (f) => fieldCapability("apify", f).supported
            ),
            credential,
            workspaceId,
            cacheTtlMs,
            allowLive,
            fetchImpl,
            fixtureProfile,
            fixtureCompany,
            profileDepth,
            billingMode,
            remainingChargeUsd: budgetRemaining,
            signal,
            lookupSession: apifySession,
          });
          report.providerRequests += apify.lookups || 0;
          if (apify.estimatedChargeUsd) {
            report.estimatedChargeUsd += apify.estimatedChargeUsd;
            if (budgetRemaining != null) {
              budgetRemaining = Math.max(
                0,
                budgetRemaining - Number(apify.estimatedChargeUsd || 0)
              );
            }
          }
          patch = { ...patch, ...apify.patch };
          fieldMeta = { ...fieldMeta, ...apify.fieldMeta };
          const statuses = apify.statuses || [];
          providerStatuses = statuses;
          if (statuses.some((s) => s.status === "unmatched")) {
            report.unmatched += 1;
            itemStatus.status = "unmatched";
          }
          if (statuses.some((s) => s.reason === "apify_budget_exhausted")) {
            itemStatus.reason = "apify_budget_exhausted";
          }
        }
      } else if (provider === "hunter") {
        if (report.providerRequests >= lookupCap) {
          itemStatus.status = "skipped";
          itemStatus.reason = "max_external_lookups_reached";
          report.skipped += 1;
        } else {
          const hunter = await enrichHunter({
            identity,
            missingFields: remainingMissing,
            credential,
            workspaceId,
            cacheTtlMs,
            allowLive,
            fetchImpl,
            fixtureFinder,
            fixtureVerifier,
            operation,
          });
          report.providerRequests += hunter.lookups || 0;
          patch = { ...patch, ...hunter.patch };
          fieldMeta = { ...fieldMeta, ...hunter.fieldMeta };
          const statuses = hunter.statuses || [];
          providerStatuses = statuses;
          if (statuses.some((s) => s.status === "unmatched")) {
            report.unmatched += 1;
            itemStatus.status = "unmatched";
          }
        }
      }

      if (
        identity.person.status === "ambiguous" &&
        missing.some((f) => f.startsWith("author.") || f.startsWith("contact."))
      ) {
        // M13.2.12: keep native post-content business contacts (proposal emails/phones).
        // Only strip provider-inferred contact fields when person identity is ambiguous.
        for (const key of Object.keys(patch)) {
          if (!key.startsWith("contact.")) continue;
          const meta = fieldMeta[key];
          const fromPost =
            meta &&
            (meta.provider === "opsai_native" ||
              meta.sourceReference === "post_content");
          if (!fromPost) {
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
        refreshExisting: useRefresh,
        fieldMeta,
      });
      itemStatus.applied = merged.applied;
      itemStatus.preserved = (merged.skipped || [])
        .filter((s) => s.reason === "preserve_existing")
        .map((s) => s.path);
      itemStatus.rejectedEmpty = (merged.skipped || [])
        .filter((s) => s.reason === "empty_incoming")
        .map((s) => s.path);
      report.fieldsPopulated += merged.applied.length;
      report.preservedExistingFields += itemStatus.preserved.length;

      const externalApplied = merged.applied.filter((p) => {
        const meta = merged.item?._enrichment?.fields?.[p];
        return meta && meta.provider && meta.provider !== "opsai_native";
      });
      const localApplied = merged.applied.filter((p) => {
        const meta = merged.item?._enrichment?.fields?.[p];
        return !meta || meta.provider === "opsai_native";
      });
      itemStatus.externalFieldsApplied = externalApplied.length;
      itemStatus.localFieldsApplied = localApplied.length;
      report.externalFieldsApplied =
        (report.externalFieldsApplied || 0) + externalApplied.length;
      report.localFieldsApplied =
        (report.localFieldsApplied || 0) + localApplied.length;

      const unmatchedReasons = providerStatuses
        .filter((s) => s.status === "unmatched" || s.status === "unresolved")
        .map(
          (s) =>
            `${s.kind || "entity"}:${s.reason || "no_provider_result"}`
        );
      const mismatchRejected = providerStatuses.filter(
        (s) => s.reason === "identity_mismatch"
      ).length;
      if (mismatchRejected) {
        report.rejectedMismatchedFields += mismatchRejected;
        itemStatus.rejectedMismatched = mismatchRejected;
      }

      // Status / counters must agree with UI (enrichmentStatus on the item).
      // Do not count a lead as enriched when provider match failed and only
      // local/native fields (or nothing durable) were applied after unmatched.
      if (itemStatus.status === "unmatched") {
        if (!itemStatus.reason) {
          itemStatus.reason =
            unmatchedReasons.join(";") || "no_provider_result";
        }
        if (externalApplied.length) {
          // Person or company matched enough fields → partial, not unmatched.
          itemStatus.status = "partial";
          report.unmatched = Math.max(0, (report.unmatched || 0) - 1);
          report.enriched += 1;
          report.enrichedPartial += 1;
        }
        // else: remain unmatched; do not increment enriched
      } else if (merged.applied.length) {
        if (itemStatus.status === "skipped") {
          itemStatus.status =
            externalApplied.length && localApplied.length
              ? "partial"
              : externalApplied.length
                ? "enriched"
                : localApplied.length
                  ? "partial"
                  : "enriched";
        }
        if (itemStatus.status === "enriched") {
          report.enriched += 1;
          report.enrichedFull += 1;
        } else if (itemStatus.status === "partial") {
          report.enriched += 1;
          report.enrichedPartial += 1;
        }
      } else if (itemStatus.status === "skipped") {
        itemStatus.reason = itemStatus.reason || "nothing_applied";
        report.skipped += 1;
      }

      const afterItem = merged.item;
      // M13.2.14A — re-evaluate excluded business markets after enrichment
      // may have added company/author location. Does not drop the record;
      // stamps marketExclusion for downstream Filter / sales routing.
      try {
        const excluded =
          afterItem?._meta?.excludedBusinessMarkets ||
          base?._meta?.excludedBusinessMarkets ||
          [];
        if (Array.isArray(excluded) && excluded.length) {
          const {
            reevaluateMarketEligibility,
          } = require("../linkedinLeadDiscovery/geography");
          const re = reevaluateMarketEligibility(afterItem, excluded);
          afterItem.geography = re.geography;
          afterItem.marketExclusion = re.marketExclusion;
          if (re.reviewRequired) afterItem.reviewRequired = true;
          if (re.marketExclusion?.exclude) {
            afterItem.salesOutputEligible = false;
            itemStatus.marketExcluded = true;
            itemStatus.marketExclusionReason = re.marketExclusion.reason;
            report.marketExcluded = (report.marketExcluded || 0) + 1;
          }
        }
      } catch {
        /* market re-eval must not break enrichment */
      }
      afterItem.enrichmentStatus = itemStatus.status;
      afterItem.enrichmentDetail = itemStatus;
      const priorMeta =
        afterItem._meta && typeof afterItem._meta === "object"
          ? afterItem._meta
          : null;
      afterItem._meta = {
        ...(priorMeta || {}),
        provider: "data_enrichment",
        sourceProvider:
          priorMeta?.provider && priorMeta.provider !== "data_enrichment"
            ? priorMeta.provider
            : priorMeta?.sourceProvider || null,
      };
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
      const after = completenessScore(base, effectiveFields);
      afterFilled += after.filled;
      const failMeta =
        base._meta && typeof base._meta === "object" ? base._meta : null;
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
          _meta: {
            ...(failMeta || {}),
            provider: "data_enrichment",
            sourceProvider:
              failMeta?.provider && failMeta.provider !== "data_enrichment"
                ? failMeta.provider
                : failMeta?.sourceProvider || null,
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
  if (budgetRemaining != null) {
    report.remainingChargeUsd = budgetRemaining;
  }

  // Preserve leads beyond maxLeads — never silently discard.
  for (let i = limit; i < rawItems.length; i += 1) {
    const raw = rawItems[i];
    const base =
      raw && typeof raw === "object" && raw.json && typeof raw.json === "object"
        ? cloneJson(raw.json)
        : cloneJson(raw || {});
    const pairedItem = raw?.pairedItem;
    report.notProcessed += 1;
    outItems.push({
      json: {
        ...base,
        enrichmentStatus: "not_processed",
        enrichmentDetail: {
          index: i,
          status: "not_processed",
          reason: "max_leads_reached",
        },
      },
      ...(pairedItem != null ? { pairedItem } : {}),
    });
    diag("item_skipped", { index: i, reason: "max_leads_reached" });
  }

  report.outputCount = outItems.length;
  report.enrichmentDurationMs = Date.now() - enrichStartedAt;
  if (apifySession) {
    report.apifyBatch = apifySession.stats();
    report.cacheFieldsReused =
      (report.cacheFieldsReused || 0) +
      Number(apifySession.stats().cacheHits || 0);
  }
  diag("progress", {
    stage: "completed",
    processed: report.processed,
    remaining: 0,
    enriched: report.enriched,
    skipped: report.skipped,
    unmatched: report.unmatched,
    failed: report.failed,
    externalFieldsApplied: report.externalFieldsApplied || 0,
  });
  diag("output_count", {
    outputCount: report.outputCount,
    enriched: report.enriched,
    skipped: report.skipped,
    unmatched: report.unmatched,
    failed: report.failed,
    notProcessed: report.notProcessed,
    providerRequests: report.providerRequests,
    externalFieldsApplied: report.externalFieldsApplied || 0,
  });
  diag("completed", {
    outputCount: report.outputCount,
    enriched: report.enriched,
    unmatched: report.unmatched,
    skipped: report.skipped,
    failed: report.failed,
    notProcessed: report.notProcessed,
    providerRequests: report.providerRequests,
    externalFieldsApplied: report.externalFieldsApplied || 0,
    fieldsPopulated: report.fieldsPopulated || 0,
  });

  return { items: outItems, report };
};

module.exports = {
  enrichItems,
  shouldSkipPaidEnrichment,
  providerSupportsOperation,
  resolveMappedInput,
  runProvider,
};
