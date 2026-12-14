/**
 * LinkedIn Lead Discovery Native — domain service + Native adapter (M10.1).
 * Independent of Instagram / Meta Ads / Facebook Page / GSC / GA4.
 */

const AppError = require("../utils/AppError");
const { getPublicLibrary } = require("./linkedinLeadDiscovery/keywordLibrary");
const {
  buildSearchQueries,
  buildPhraseCoverage,
} = require("./linkedinLeadDiscovery/keywordEngine");
const { assignLeadIdentities } = require("./leadRegistry/assign");
const {
  PROVIDERS,
  normalizeProviderId,
  getProviderDescriptor,
  providerSupports,
} = require("./linkedinLeadDiscovery/providerInterface");
const opsaiNative = require("./linkedinLeadDiscovery/opsaiNativeProvider");
const apify = require("./linkedinLeadDiscovery/apifyProvider");

const OPERATIONS = Object.freeze({
  discover_by_category: Object.freeze({
    id: "discover_by_category",
    label: "Discover Leads by Service Category",
    mode: "category",
  }),
  discover_by_custom_keywords: Object.freeze({
    id: "discover_by_custom_keywords",
    label: "Discover Leads by Custom Keywords",
    mode: "custom",
  }),
  search_posts: Object.freeze({
    id: "search_posts",
    label: "Search LinkedIn Posts",
    mode: "search_posts",
  }),
  get_post_details: Object.freeze({
    id: "get_post_details",
    label: "Get Post Details",
    mode: "get_post_details",
  }),
});

const SECRET_KEY_RE =
  /(access[_-]?token|api[_-]?token|refresh[_-]?token|client[_-]?secret|cookie|authorization|^password$|^secret$|^token$)/i;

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

const sanitizeLinkedInLeadDiscoveryNodeData = (data) => {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const next = stripSecretKeys(data);
  if (next.operation != null) next.operation = String(next.operation).trim();
  if (next.dataProvider != null) {
    next.dataProvider = normalizeProviderId(next.dataProvider);
  }
  if (next.maxResults != null) {
    const {
      clampMaxLeads,
    } = require("./linkedinLeadDiscovery/limits");
    const n = Number(next.maxResults);
    next.maxResults = Number.isFinite(n) ? clampMaxLeads(n, 100) : 100;
  }
  if (next.leadLimitMode != null) {
    const m = String(next.leadLimitMode).trim().toLowerCase();
    next.leadLimitMode =
      m === "per_category" || m === "per-category" || m === "percategory"
        ? "per_category"
        : "total";
  }
  if (Array.isArray(next.categoryIds)) {
    next.categoryIds = next.categoryIds.map(String);
  }
  if (Array.isArray(next.intentIds)) {
    next.intentIds = next.intentIds.map(String);
  }
  {
    const { parseKeywordList } = require("./linkedinLeadDiscovery/keywordList");
    if (next.customKeywords != null) {
      next.customKeywords = parseKeywordList(next.customKeywords);
    }
    if (next.additionalKeywords != null) {
      next.additionalKeywords = parseKeywordList(next.additionalKeywords);
    }
    if (next.excludeKeywords != null) {
      next.excludeKeywords = parseKeywordList(next.excludeKeywords);
    }
  }
  if (next.postUrl != null) next.postUrl = String(next.postUrl).trim();
  if (next.postId != null) next.postId = String(next.postId).trim();
  if (next.nativeSource != null) {
    next.nativeSource = String(next.nativeSource).trim();
  }
  if (next.nativeFeedUrl != null) {
    next.nativeFeedUrl = String(next.nativeFeedUrl).trim();
  }
  if (next.nativeFeedCredentialId != null) {
    next.nativeFeedCredentialId = String(next.nativeFeedCredentialId).trim();
  }
  if (next.nativeDatasetJson != null) {
    next.nativeDatasetJson = String(next.nativeDatasetJson);
  }
  if (Array.isArray(next.datasetPosts)) {
    next.datasetPosts = next.datasetPosts.filter(
      (row) => row && typeof row === "object"
    );
  }
  if (next.perigonCredentialId != null) {
    next.perigonCredentialId = String(next.perigonCredentialId).trim();
  }
  if (next.contentType != null) {
    next.contentType = String(next.contentType).trim();
  }
  if (next.authorTitle != null) {
    next.authorTitle = String(next.authorTitle).trim();
  }
  // Clear incompatible stale params by operation.
  const op = next.operation || "discover_by_category";
  if (op === "get_post_details") {
    delete next.categoryIds;
    delete next.intentExpansion;
    delete next.intentIds;
    delete next.customKeywords;
  }
  if (op === "discover_by_custom_keywords" || op === "search_posts") {
    delete next.categoryIds;
  }
  if (op === "discover_by_category") {
    // keep categoryIds
  }
  if (next.qualificationMode != null) {
    const q = String(next.qualificationMode)
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (
      q === "all" ||
      q === "all_posts" ||
      q === "all_retrieved" ||
      q === "all_retrieved_posts"
    ) {
      next.qualificationMode = "all";
    } else if (q === "candidates" || q === "broader" || q === "candidate") {
      next.qualificationMode = "candidates";
    } else if (q === "qualified" || q === "buyers" || q === "strict") {
      next.qualificationMode = "qualified";
    } else if (!q) {
      next.qualificationMode = null;
    } else {
      // Unknown: leave as-is only if already a known token; else null.
      next.qualificationMode = null;
    }
  }
  if (next.dedupePolicy != null) {
    const d = String(next.dedupePolicy).trim().toLowerCase();
    next.dedupePolicy = d === "company" ? "company" : "post";
  }
  if (next.searchStrategy != null) {
    const {
      normalizeSearchStrategy,
    } = require("./linkedinLeadDiscovery/buyerPriorityVariants");
    next.searchStrategy = normalizeSearchStrategy(next.searchStrategy);
  }
  if (next.geoMode != null || next.geographicMode != null) {
    const { normalizeGeoMode, parseCountryList } = require("./linkedinLeadDiscovery/geography");
    next.geoMode = normalizeGeoMode(next.geoMode || next.geographicMode);
    delete next.geographicMode;
  }
  if (next.priorityCountries != null) {
    const { parseCountryList } = require("./linkedinLeadDiscovery/geography");
    next.priorityCountries = parseCountryList(next.priorityCountries);
  }
  if (next.excludedBusinessMarkets != null) {
    const { parseCountryList } = require("./linkedinLeadDiscovery/geography");
    next.excludedBusinessMarkets = parseCountryList(
      next.excludedBusinessMarkets
    );
  }
  if (next.indiaSharePercent != null) {
    const n = Number(next.indiaSharePercent);
    next.indiaSharePercent = Number.isFinite(n)
      ? Math.min(Math.max(Math.round(n), 0), 100)
      : 70;
  }
  if (next.targetGenuineLeads != null) {
    const n = Number(next.targetGenuineLeads);
    next.targetGenuineLeads =
      Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 500) : null;
  }
  if (next.maxActorRequests != null && next.maxActorRequests !== "") {
    const {
      MAX_ACTOR_REQUESTS_CAP,
    } = require("./linkedinLeadDiscovery/limits");
    const n = Number(next.maxActorRequests);
    next.maxActorRequests =
      Number.isFinite(n) && n > 0
        ? Math.min(Math.round(n), MAX_ACTOR_REQUESTS_CAP)
        : null;
  }
  if (next.extendedPublicationPeriod != null) {
    next.extendedPublicationPeriod = String(
      next.extendedPublicationPeriod || ""
    ).trim() || null;
  }
  if (next.enableExtendedPublicationWindow != null) {
    next.enableExtendedPublicationWindow =
      next.enableExtendedPublicationWindow === true;
  }
  if (normalizeProviderId(next.dataProvider) !== "apify") {
    delete next.apifyBillingMode;
    delete next.apifyCredentialId;
  }
  if (normalizeProviderId(next.dataProvider) !== "opsai_native") {
    delete next.nativeSource;
    delete next.nativeFeedUrl;
    delete next.nativeFeedCredentialId;
    delete next.nativeDatasetJson;
    delete next.datasetPosts;
    delete next.perigonCredentialId;
    delete next.contentType;
    delete next.authorTitle;
  } else {
    const src = String(next.nativeSource || "").trim().toLowerCase();
    if (src !== "perigon") {
      // Keep credential id for reload when switching back; do not clear silently.
    }
    if (src === "perigon") {
      delete next.nativeFeedUrl;
      delete next.nativeFeedCredentialId;
      delete next.nativeDatasetJson;
      delete next.datasetPosts;
    }
    if (src === "authorized_feed" || src === "feed") {
      delete next.nativeDatasetJson;
      delete next.datasetPosts;
    }
    if (src === "user_dataset" || src === "previous_node") {
      delete next.nativeFeedUrl;
      delete next.nativeFeedCredentialId;
    }
  }
  return next;
};

const resolveProvider = (providerId) => {
  const id = normalizeProviderId(providerId);
  if (id === "apify") return apify;
  return opsaiNative;
};

const leadError = (message, code, status = 400) =>
  new AppError(message, status, code);

const parseDatasetPosts = (data) => {
  if (Array.isArray(data.datasetPosts) && data.datasetPosts.length) {
    return data.datasetPosts;
  }
  const raw = String(data.nativeDatasetJson || "").trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.posts)) return parsed.posts;
      if (Array.isArray(parsed.items)) return parsed.items;
      return [parsed];
    }
  } catch (_) {
    throw leadError(
      "User-provided Dataset JSON is invalid. Provide a JSON array of posts.",
      "LINKEDIN_LEAD_NATIVE_DATASET_INVALID"
    );
  }
  return [];
};

const resolveNativeFeedCredential = async (data, context) => {
  if (context?.nativeFeedCredential) return context.nativeFeedCredential;
  const credentialId = String(data.nativeFeedCredentialId || "").trim();
  if (!credentialId) return null;
  const workspaceId = String(
    context?.workspaceId || context?.workspace?.id || ""
  ).trim();
  if (!workspaceId) return null;
  const credentials = require("../modules/workflows/credentials.service");
  return credentials.getForWorkspace(credentialId, workspaceId);
};

const resolveApifyCredential = async (data, context) => {
  if (normalizeProviderId(data.dataProvider) !== "apify") return null;
  if (context?.apifyCredential) return context.apifyCredential;
  const credentialId = String(data.apifyCredentialId || "").trim();
  if (!credentialId) {
    throw leadError(
      "Select an Apify API token credential before running with the Apify provider.",
      "LINKEDIN_LEAD_APIFY_NOT_CONNECTED"
    );
  }
  const workspaceId = String(
    context?.workspaceId || context?.workspace?.id || ""
  ).trim();
  if (!workspaceId) {
    throw leadError(
      "Workspace context is required to resolve the Apify credential.",
      "LINKEDIN_LEAD_APIFY_NOT_CONNECTED"
    );
  }
  const credentials = require("../modules/workflows/credentials.service");
  const credential = await credentials.getForWorkspace(credentialId, workspaceId);
  if (!credential || credential.type !== "apify") {
    throw leadError(
      "Apify credential not found for this workspace.",
      "LINKEDIN_LEAD_APIFY_NOT_CONNECTED",
      404
    );
  }
  return credential;
};

const resolvePerigonCredential = async (data, context) => {
  if (normalizeProviderId(data.dataProvider) !== "opsai_native") return null;
  const nativeSource = String(data.nativeSource || "").trim().toLowerCase();
  if (nativeSource !== "perigon") return null;
  if (context?.perigonCredential) return context.perigonCredential;
  const credentialId = String(data.perigonCredentialId || "").trim();
  if (!credentialId) {
    throw leadError(
      "Select a Perigon API key credential before running with the Perigon Native source.",
      "LINKEDIN_LEAD_PERIGON_NOT_CONNECTED"
    );
  }
  const workspaceId = String(
    context?.workspaceId || context?.workspace?.id || ""
  ).trim();
  if (!workspaceId) {
    throw leadError(
      "Workspace context is required to resolve the Perigon credential.",
      "LINKEDIN_LEAD_PERIGON_NOT_CONNECTED"
    );
  }
  const credentials = require("../modules/workflows/credentials.service");
  const credential = await credentials.getForWorkspace(credentialId, workspaceId);
  if (!credential || credential.type !== "perigon") {
    throw leadError(
      "Perigon credential not found for this workspace.",
      "LINKEDIN_LEAD_PERIGON_NOT_CONNECTED",
      404
    );
  }
  return credential;
};

const executeLinkedInLeadDiscoveryNode = async (node, context) => {
  const data = sanitizeLinkedInLeadDiscoveryNodeData(node?.data || {});
  const operation = String(data.operation || "discover_by_category").trim();
  const providerId = normalizeProviderId(data.dataProvider);
  const provider = resolveProvider(providerId);
  const descriptor = getProviderDescriptor(providerId);

  if (!OPERATIONS[operation]) {
    throw leadError(
      "Unsupported LinkedIn Lead Discovery operation.",
      "LINKEDIN_LEAD_OPERATION_UNSUPPORTED"
    );
  }
  if (!providerSupports(providerId, operation)) {
    throw leadError(
      `${descriptor.label} does not support ${OPERATIONS[operation].label}.`,
      "LINKEDIN_LEAD_CAPABILITY_UNSUPPORTED"
    );
  }

  const inputItems = Array.isArray(context?.inputItems)
    ? context.inputItems
    : Array.isArray(context?.items)
      ? context.items
      : [];
  const datasetPosts =
    providerId === "opsai_native" ? parseDatasetPosts(data) : [];
  const useFixtures = data.useFixtures === true;
  const signal = context?.signal || context?.abortSignal || undefined;
  const apifyCredential =
    providerId === "apify"
      ? await resolveApifyCredential(data, context)
      : null;
  const perigonCredential =
    providerId === "opsai_native"
      ? await resolvePerigonCredential(data, context)
      : null;

  let nativeFeedUrl = "";
  let nativeFeedToken = "";
  if (providerId === "opsai_native") {
    nativeFeedUrl = String(data.nativeFeedUrl || "").trim();
    const feedCred = await resolveNativeFeedCredential(data, context);
    if (feedCred) {
      const {
        resolveFeedToken,
      } = require("./linkedinLeadDiscovery/nativeCollection/feedConnection");
      nativeFeedToken = resolveFeedToken(feedCred);
    }
  }

  const nativeSpec = {
    nativeSource: data.nativeSource,
    feedUrl: nativeFeedUrl || undefined,
    feedToken: nativeFeedToken || undefined,
    perigonCredential: perigonCredential || undefined,
    contentType: data.contentType || undefined,
    authorTitle: data.authorTitle || undefined,
    perigonClient: context?.perigonClient,
    perigonFetchImpl: context?.perigonFetchImpl,
  };

  // Capability gate: Perigon does not support Get Post Details.
  if (
    operation === "get_post_details" &&
    String(data.nativeSource || "").trim().toLowerCase() === "perigon"
  ) {
    throw leadError(
      "Get Post Details is not supported for Perigon. Perigon does not document a direct individual-post URL lookup. Switch Native source or use Apify.",
      "LINKEDIN_LEAD_PERIGON_UNSUPPORTED_OPERATION"
    );
  }

  if (operation === "get_post_details") {
    const result = await provider.getPostDetails({
      postUrl: data.postUrl,
      postId: data.postId,
      live: data.live === true,
      useFixtures,
      inputItems,
      datasetPosts,
      signal,
      credentialId: data.apifyCredentialId,
      credential: apifyCredential,
      billingMode: data.apifyBillingMode || "free",
      apifyClient: context?.apifyClient,
      fetchImpl: context?.apifyFetchImpl || context?.fetchImpl,
      ...nativeSpec,
    });
    return await wrapResult(result, {
      operation,
      providerId,
      queries: [],
      executionDate:
        context?.run?.startedAt ||
        context?.executionStartedAt ||
        (context?.now instanceof Date
          ? context.now.toISOString()
          : context?.now) ||
        new Date().toISOString(),
    });
  }

  const {
    normalizeSearchStrategy,
  } = require("./linkedinLeadDiscovery/buyerPriorityVariants");
  const resolvedStrategy = normalizeSearchStrategy(
    data.searchStrategy || "existing"
  );
  const queryPlan = buildSearchQueries({
    mode: OPERATIONS[operation].mode,
    categoryIds: data.categoryIds,
    customKeywords: data.customKeywords || data.searchKeywords,
    additionalKeywords: data.additionalKeywords,
    keywordOverrides: data.keywordOverrides,
    intentExpansion:
      resolvedStrategy === "direct" ? false : data.intentExpansion === true,
    intentIds: data.intentIds,
    maxQueries: data.maxQueries || 500,
    leadLimitMode: data.leadLimitMode || "total",
    maxLeads: data.maxResults || 100,
    balanceCategories: true,
    searchStrategy: resolvedStrategy,
    geoMode:
      resolvedStrategy === "direct" ? "global" : data.geoMode || "global",
    priorityCountries: data.priorityCountries || ["IN"],
    indiaSharePercent: data.indiaSharePercent != null ? data.indiaSharePercent : 70,
  });

  if (!queryPlan.queries.length) {
    throw leadError(
      operation === "discover_by_category"
        ? "Select at least one service category (or provide keyword overrides)."
        : "Provide at least one search keyword.",
      "LINKEDIN_LEAD_KEYWORDS_REQUIRED"
    );
  }

  const executionDate =
    context?.run?.startedAt ||
    context?.executionStartedAt ||
    (context?.now instanceof Date
      ? context.now.toISOString()
      : context?.now) ||
    new Date().toISOString();

  const effectiveMaxOutput =
    queryPlan.leadLimit?.effectiveMaxOutput || data.maxResults || 25;

  const reportProgress = async (progress) => {
    if (typeof context?.reportNodeProgress === "function") {
      try {
        await context.reportNodeProgress(progress);
      } catch {
        /* progress must not break discovery */
      }
    }
  };
  await reportProgress({
    stage: "searching",
    queriesPlanned: queryPlan.queries.length,
    searchStrategy: data.searchStrategy || queryPlan.searchStrategy || "existing",
    maxLeads: data.maxResults || 25,
    targetGenuineLeads: data.targetGenuineLeads || null,
  });

  const result = await provider.search({
    operation,
    resource: operation === "search_posts" ? "post" : "lead",
    queries: queryPlan.queries,
    queryCategoryIds: queryPlan.queryCategoryIds,
    categoryIds: queryPlan.categoryIds || data.categoryIds,
    maxResults: effectiveMaxOutput,
    configuredMaxLeads: data.maxResults || 25,
    leadLimitMode: queryPlan.leadLimit?.leadLimitMode || data.leadLimitMode || "total",
    categorySearchTargets: queryPlan.leadLimit?.categorySearchTargets || {},
    publicationPeriod: data.publicationPeriod || "past-week",
    sortBy: data.sortBy || "recent",
    qualificationMode: data.qualificationMode,
    searchStrategy: data.searchStrategy || queryPlan.searchStrategy || "existing",
    geoMode: data.geoMode || "global",
    excludedBusinessMarkets: data.excludedBusinessMarkets || [],
    targetGenuineLeads: data.targetGenuineLeads || null,
    maxActorRequests: data.maxActorRequests || null,
    enableExtendedPublicationWindow:
      data.enableExtendedPublicationWindow === true,
    extendedPublicationPeriod: data.extendedPublicationPeriod || "past-week",
    live: data.live === true,
    useFixtures,
    inputItems,
    datasetPosts,
    signal,
    credentialId: data.apifyCredentialId,
    credential: apifyCredential,
    billingMode: data.apifyBillingMode || "free",
    workspaceId: String(
      context?.workspaceId || context?.workspace?.id || ""
    ).trim(),
    workflowRunId: String(
      context?.runId ||
        context?.currentRunId ||
        context?.run?.id ||
        context?.executionId ||
        ""
    ).trim(),
    nodeId: String(node?.id || context?.currentNodeId || "").trim(),
    apifyClient: context?.apifyClient,
    fetchImpl: context?.apifyFetchImpl || context?.fetchImpl,
    ...nativeSpec,
  });

  await reportProgress({
    stage: "qualifying",
    queriesPlanned: queryPlan.queries.length,
    queriesExecuted: result?.providerMeta?.coverage?.completedBatches
      ? result.providerMeta.coverage.completedBatches *
        (result.providerMeta.queryBatchSize || 1)
      : null,
    actorRequests: result?.providerMeta?.actorRequestsStarted ?? null,
    configuredMaxActorRequests:
      result?.providerMeta?.configuredMaxActorRequests ?? null,
    effectiveMaxActorRequests:
      result?.providerMeta?.effectiveMaxActorRequests ??
      result?.providerMeta?.maxActorRequests ??
      null,
    actorRequestsRemaining:
      result?.providerMeta?.actorRequestsRemaining ?? null,
    estimatedSearchCoverage:
      result?.providerMeta?.estimatedSearchCoverage ?? null,
    rawPostsRetrieved: result?.providerMeta?.rawPostsRetrieved ?? null,
    stopReason: result?.providerMeta?.stopReason || null,
    genuineLeads: result?.providerMeta?.actualGenuineLeads ?? null,
    estimatedCostUsd:
      result?.providerMeta?.sharedBudget?.estimatedConsumedUsd ?? null,
  });

  return await wrapResult(result, {
    operation,
    providerId,
    queryPlan,
    excludeFilter: {
      excludeKeywords: data.excludeKeywords,
      excludeMatchMode: data.excludeMatchMode || "phrase",
    },
    executionDate,
    workspaceId: String(
      context?.workspaceId || context?.workspace?.id || ""
    ).trim(),
    workflowId: String(
      context?.workflowId || context?.workflow?.id || node?.workflowId || ""
    ).trim(),
    dedupePolicy: data.dedupePolicy || "post",
    companyNewOpportunityMode:
      data.companyNewOpportunityMode || "flag_review",
    effectiveMaxOutput,
    executedConfig: {
      qualificationMode: data.qualificationMode || null,
      sortBy: data.sortBy || "recent",
      searchStrategy: data.searchStrategy || "existing",
      geoMode: data.geoMode || "global",
      priorityCountries: data.priorityCountries || [],
      excludedBusinessMarkets: data.excludedBusinessMarkets || [],
      publicationPeriod: data.publicationPeriod || "past-week",
      maxResults: data.maxResults || 25,
      maxActorRequests: data.maxActorRequests || null,
      leadLimitMode: data.leadLimitMode || "total",
      dedupePolicy: data.dedupePolicy || "post",
      intentExpansion: data.intentExpansion === true,
      targetGenuineLeads: data.targetGenuineLeads || null,
      excludeKeywordCount: Array.isArray(data.excludeKeywords)
        ? data.excludeKeywords.length
        : 0,
      categoryIds: data.categoryIds || [],
    },
  });
};

const wrapResult = async (
  result,
  {
    operation,
    providerId,
    queryPlan,
    queries,
    excludeFilter,
    executionDate = null,
    workspaceId = "",
    workflowId = "",
    dedupePolicy = "post",
    companyNewOpportunityMode = "flag_review",
    effectiveMaxOutput = null,
    executedConfig = null,
  } = {}
) => {
  const rawItems = Array.isArray(result?.items) ? result.items : [];
  let items = rawItems.map((row) =>
    row && typeof row === "object" && row.json && typeof row.json === "object"
      ? row
      : { json: row }
  );
  const isDiscovery =
    operation === "discover_by_category" ||
    operation === "discover_by_custom_keywords";
  let excludedByKeyword = 0;
  if (isDiscovery && excludeFilter) {
    const { applyExcludeKeywords } = require("./linkedinLeadDiscovery/excludeKeywords");
    const filtered = applyExcludeKeywords(items, excludeFilter);
    excludedByKeyword = filtered.excludedCount;
    items = filtered.items;
  }

  // Stamp executionDate (actual run start) — never substitute publishedAt.
  if (executionDate) {
    items = items.map((row) => ({
      ...row,
      json: {
        ...(row.json || {}),
        executionDate,
        _meta: {
          ...((row.json && row.json._meta) || {}),
          executionDate,
        },
      },
    }));
  }

  let leadRegistryDiag = null;
  if (workspaceId && isDiscovery) {
    const assigned = await assignLeadIdentities(
      items.map((row) => row.json),
      {
        workspaceId,
        workflowId,
        sourcePlatform: "linkedin",
        dedupePolicy,
        companyNewOpportunityMode,
      }
    );
    leadRegistryDiag = assigned.diagnostics;
    items = assigned.items.map((row) => ({ json: row }));
  }

  // M13.2.11 — observation-only duplicate-requirement flags (no eligibility change).
  // M13.2.14 — geography annotate + optional excluded business markets.
  let excludedByMarket = 0;
  if (isDiscovery && items.length) {
    try {
      const {
        annotateRelevanceObservation,
        annotateDuplicateRequirementSuspects,
      } = require("./linkedinLeadDiscovery/relevanceObservation");
      const {
        annotateGeography,
        shouldExcludeByBusinessMarket,
      } = require("./linkedinLeadDiscovery/geography");
      let annotated = annotateDuplicateRequirementSuspects(
        annotateRelevanceObservation(items.map((row) => row.json || row))
      );
      annotated = annotated.map((row) => ({
        ...row,
        ...annotateGeography(row),
      }));
      const excludedMarkets = executedConfig?.excludedBusinessMarkets || [];
      if (Array.isArray(excludedMarkets) && excludedMarkets.length) {
        const kept = [];
        for (const row of annotated) {
          const decision = shouldExcludeByBusinessMarket(row, excludedMarkets);
          const geo = decision.geography || row.geography;
          const next = {
            ...row,
            geography: geo,
            reviewRequired:
              row.reviewRequired === true || decision.reviewRequired === true,
            marketExclusion: {
              exclude: decision.exclude === true,
              reason: decision.reason || null,
              reviewRequired: decision.reviewRequired === true,
              stage: "discovery",
            },
            _meta: {
              ...(row._meta && typeof row._meta === "object" ? row._meta : {}),
              excludedBusinessMarkets: excludedMarkets,
            },
          };
          if (decision.exclude) {
            excludedByMarket += 1;
            // Keep evidence in diagnostics path via providerMeta; drop from sales output.
            continue;
          }
          kept.push(next);
        }
        annotated = kept;
      } else {
        annotated = annotated.map((row) => ({
          ...row,
          _meta: {
            ...(row._meta && typeof row._meta === "object" ? row._meta : {}),
            excludedBusinessMarkets: excludedMarkets,
          },
        }));
      }
      items = annotated.map((row) => ({ json: row }));
    } catch (_) {
      /* observation must never break discovery */
    }
  }

  const beforeLimit = items.length;
  const outputCap =
    effectiveMaxOutput != null && Number.isFinite(Number(effectiveMaxOutput))
      ? Math.max(1, Number(effectiveMaxOutput))
      : null;
  let limitReached = false;
  if (outputCap != null && items.length > outputCap) {
    items = items.slice(0, outputCap);
    limitReached = true;
  }

  const plan = queryPlan || null;
  const phraseCoverage =
    isDiscovery && plan
      ? buildPhraseCoverage({
          categoryIds: plan.categoryIds,
          submittedQueries: plan.queries,
          originalKeywords: plan.originalKeywords,
          truncated: plan.truncated,
        })
      : null;
  const leadLimitDiag = {
    ...(plan?.leadLimit || {}),
    ...(result?.providerMeta?.leadLimit || {}),
    effectiveMaxOutput: outputCap,
    beforeLimitCount: beforeLimit,
    finalLeadCount: items.length,
    limitReached,
    stopReason: limitReached
      ? "max_leads_reached"
      : result?.providerMeta?.stopReason ||
        (items.length < (outputCap || Infinity)
          ? "insufficient_qualified_or_budget"
          : "completed"),
  };
  const providerMeta = {
    ...(result?.providerMeta && typeof result.providerMeta === "object"
      ? result.providerMeta
      : {}),
    ...(excludedByKeyword
      ? { excludedByKeyword, excludeKeywords: excludeFilter?.excludeKeywords || [] }
      : {}),
    ...(phraseCoverage ? { phraseCoverage } : {}),
    ...(leadRegistryDiag ? { leadRegistry: leadRegistryDiag } : {}),
    leadLimit: leadLimitDiag,
  };
  const qualifiedCount = items.filter((r) => r.json?.qualifiedLead === true)
    .length;
  const candidateCount = items.filter(
    (r) => r.json?.candidateOpportunity === true
  ).length;
  const genuineObsCount = items.filter(
    (r) => r.json?.relevanceStatus === "genuine"
  ).length;
  const potentialObsCount = items.filter(
    (r) => r.json?.relevanceStatus === "potential"
  ).length;
  const qModeResolved =
    result?.providerMeta?.relevance?.qualificationMode ||
    executedConfig?.qualificationMode ||
    null;
  const targetGenuine =
    executedConfig?.targetGenuineLeads != null
      ? Number(executedConfig.targetGenuineLeads)
      : null;
  const targetReached =
    targetGenuine != null ? genuineObsCount >= targetGenuine : null;
  const stopReason =
    result?.providerMeta?.stopReason ||
    leadLimitDiag.stopReason ||
    "completed";
  const qualificationLabel =
    qModeResolved === "qualified"
      ? "Qualified buyers only"
      : qModeResolved === "candidates"
        ? "Broader candidates"
        : qModeResolved === "all"
          ? "All retrieved posts"
          : "Qualification mode not recorded";
  return {
    items,
    output: {
      resource: operation === "search_posts" || operation === "get_post_details" ? "post" : "lead",
      operation,
      dataProvider: providerId,
      rowCount: items.length,
      queryCount: plan?.queryCount ?? (queries || []).length,
      originalKeywordCount: plan?.originalKeywords?.length ?? null,
      expandedKeywordCount: plan?.expandedKeywords?.length ?? null,
      additionalKeywordCount: plan?.additionalKeywordCount ?? null,
      truncatedQueries: Boolean(plan?.truncated),
      phraseCoverage,
      leadLimit: leadLimitDiag,
      qualifiedLeadCount: qualifiedCount,
      candidateOpportunityCount: candidateCount,
      genuineOpportunityCount: genuineObsCount,
      potentialOpportunityCount: potentialObsCount,
      leadRegistry: leadRegistryDiag,
      excludedByKeyword,
      excludedByBusinessMarket: excludedByMarket,
      paging: result?.paging || null,
      providerMeta,
      coverage: result?.providerMeta?.coverage || null,
      executedConfig: {
        ...(executedConfig || {}),
        qualificationModeResolved: qModeResolved,
        searchStrategy: plan?.searchStrategy || executedConfig?.searchStrategy,
        geoMode: plan?.geoMode || executedConfig?.geoMode,
        geoAllocation: plan?.geoAllocation || null,
        buyerPriorityVariantsAdded: plan?.buyerPriorityVariantsAdded || 0,
        selectedQueries: plan?.queries || queries || [],
        queryCount: plan?.queryCount ?? (queries || []).length,
        configuredMaxLeads: leadLimitDiag.configuredMaxLeads || executedConfig?.maxResults,
        effectiveMaxLeads: leadLimitDiag.effectiveMaxOutput,
        configuredMaxActorRequests:
          providerMeta?.configuredMaxActorRequests ??
          executedConfig?.maxActorRequests ??
          null,
        effectiveMaxActorRequests:
          providerMeta?.effectiveMaxActorRequests ??
          providerMeta?.maxActorRequests ??
          null,
        actorRequestsStarted: providerMeta?.actorRequestsStarted ?? null,
        actorRequestsRemaining: providerMeta?.actorRequestsRemaining ?? null,
        estimatedSearchCoverage: providerMeta?.estimatedSearchCoverage ?? null,
        targetGenuineLeads: targetGenuine,
        actualGenuineLeads: genuineObsCount,
        targetReached,
        targetShortfall:
          targetGenuine != null
            ? Math.max(0, targetGenuine - genuineObsCount)
            : null,
        stopReason,
      },
      qualificationMode: qModeResolved,
      qualificationLabel,
      searchStrategy: plan?.searchStrategy || executedConfig?.searchStrategy || "existing",
      resultSummaryNote:
        qModeResolved === "qualified"
          ? `Qualified buyers only — ${qualifiedCount} qualified of ${items.length} returned. Observation genuine=${genuineObsCount}, potential=${potentialObsCount}.`
          : qModeResolved === "candidates"
            ? `Broader candidates — ${items.length} opportunities (${qualifiedCount} marked qualifiedLead=true).`
            : qModeResolved === "all"
              ? `All retrieved posts — ${items.length} returned without mandatory relevance rejection (${qualifiedCount} marked qualifiedLead=true as metadata).`
              : phraseCoverage?.fullCoverage
                ? "All selected mandatory phrases were submitted to the provider."
                : "Results are public-post opportunities. Phrase coverage may be partial when query limits truncate the plan.",
      candidateNote:
        qModeResolved === "qualified"
          ? `Executed as Qualified buyers only (${qualificationLabel}).`
          : qModeResolved === "all"
            ? "All retrieved posts mode keeps classification as metadata; no automatic buyer/seller/recruitment rejection."
            : "Broader candidate mode retains borderline opportunities with qualifiedLead=false where applicable.",
    },
  };
};

const getLinkedInLeadDiscoveryCatalog = () => {
  let nativeStatus = null;
  try {
    nativeStatus = opsaiNative.getStatus();
  } catch (_) {
    nativeStatus = null;
  }
  const {
    SHEETS_COMPAT_PATHS,
    LEGACY_COMPAT_PATHS,
    SOCIALCHAMPS_MANDATORY_MAPPINGS,
    SOURCE_PLATFORM,
  } = require("./linkedinLeadDiscovery/outputContract");
  return {
    operations: Object.values(OPERATIONS),
    providers: Object.values(PROVIDERS),
    library: getPublicLibrary(),
    itemOutputPaths: [...SHEETS_COMPAT_PATHS, ...LEGACY_COMPAT_PATHS],
    sheetsCompatPaths: [...SHEETS_COMPAT_PATHS],
    socialChampsMandatoryMappings: [...SOCIALCHAMPS_MANDATORY_MAPPINGS],
    sourcePlatform: SOURCE_PLATFORM,
    nativeStatus,
    nativeSources: [
      {
        id: "perigon",
        label: "Perigon — LinkedIn Social API",
        description:
          "Authorized Perigon GET /v1/social/linkedin/posts keyword search. Requires org LinkedIn Social access.",
      },
      {
        id: "authorized_feed",
        label: "Authorized Data Feed",
        description:
          "Query an OpsAi-operated or contractually licensed opportunity feed.",
      },
      {
        id: "user_dataset",
        label: "User-provided Dataset",
        description: "Paste or supply LinkedIn posts you already have rights to use.",
      },
      {
        id: "previous_node",
        label: "Previous Node Input",
        description:
          "Match keywords against LinkedIn posts arriving from upstream workflow nodes.",
      },
    ],
    perigon: {
      endpoint: "GET https://api.perigon.io/v1/social/linkedin/posts",
      auth: "x-api-key",
      supportsGetPostDetails: false,
      docs: [
        "https://perigon.io/docs/api/social-linkedin-api",
        "https://perigon.io/docs/api/social-api-overview",
        "https://perigon.io/docs/api/authentication",
      ],
      sortBy: ["DATE_POSTED", "RELEVANCE"],
      datePosted: ["PAST_24H", "PAST_WEEK", "PAST_MONTH"],
    },
  };
};

const testNativeFeedConnection = async (args = {}) => {
  const {
    testFeedConnection,
  } = require("./linkedinLeadDiscovery/nativeCollection/feedConnection");
  return testFeedConnection(args);
};

const testPerigonConnection = async (args = {}) => {
  const perigon = require("./linkedinLeadDiscovery/perigon");
  return perigon.testPerigonConnection(args);
};

const getProviderUsageStatus = async (
  providerId,
  credential,
  { forceRefresh = false, apifyClient, fetchImpl, perigonClient } = {}
) => {
  const raw = String(providerId || "apify").trim().toLowerCase();
  if (raw === "perigon") {
    const perigon = require("./linkedinLeadDiscovery/perigon");
    return perigon.getUsageStatus({
      credential,
      forceRefresh,
      fetchImpl,
      perigonClient,
    });
  }
  const id = normalizeProviderId(raw);
  const provider = resolveProvider(id);
  if (typeof provider.getUsageStatus !== "function") {
    return {
      available: false,
      reason: "Usage status is not supported for this provider.",
      free: null,
      paid: null,
    };
  }
  return provider.getUsageStatus({
    credential,
    forceRefresh,
    apifyClient,
    fetchImpl,
  });
};

module.exports = {
  OPERATIONS,
  sanitizeLinkedInLeadDiscoveryNodeData,
  executeLinkedInLeadDiscoveryNode,
  getLinkedInLeadDiscoveryCatalog,
  getProviderUsageStatus,
  testNativeFeedConnection,
  testPerigonConnection,
  getPublicLibrary,
  buildSearchQueries,
  PROVIDERS,
  normalizeProviderId,
  providerSupports,
};
