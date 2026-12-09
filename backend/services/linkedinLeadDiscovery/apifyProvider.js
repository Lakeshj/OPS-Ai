/**
 * Optional Apify provider for LinkedIn Lead Discovery (M10.3 / M10.3.9).
 * Independent of OpsAi Native feed. Reuses shared keyword batching + normalize + dedupe.
 *
 * Actor: scrapeforge/linkedin-all-in-one (id kTfhD8wSCMRXlhNmE) — no LinkedIn cookies.
 */

const AppError = require("../../utils/AppError");
const { getProviderDescriptor } = require("./providerInterface");
const { normalizeLeadItems } = require("./normalize");
const {
  matchKeywordsInText,
  matchMasterPhrases,
  resolveMatchedCategoryIds,
} = require("./keywordEngine");
const { chunkQueries, runBatches } = require("./nativeCollection/queryBatcher");
const { dedupeRows } = require("./nativeCollection/dedupe");
const { extractToken, createApifyClient } = require("./apify/client");
const {
  fetchUsageStatus,
  assertBillingModeAllowed,
  clearUsageCache,
} = require("./apify/usage");
const { buildActorInput } = require("./apify/inputMapper");
const { runActorAndCollect } = require("./apify/runner");
const { mapApifyItems } = require("./apify/mapResults");
const {
  filterBuyerRelevance,
  shouldApplyBuyerFilter,
} = require("./buyerRelevance");
const {
  ACTOR_ID,
  ACTOR_URL,
  ACTOR_PRICING,
  DEFAULT_RUN,
} = require("./apify/constants");
const {
  reserveApifyBudget,
  reconcileApifyBudget,
} = require("../providerBudget/apifySharedBudget");

const ACTOR = getProviderDescriptor("apify");

const resolveClient = (spec = {}) => {
  if (spec.apifyClient) return spec.apifyClient;
  const token = extractToken(spec.credential);
  return createApifyClient({
    token,
    fetchImpl: spec.fetchImpl,
    actorId: spec.actorId || ACTOR_ID,
  });
};

const enrichMatches = (rows, queries, { categoryIds } = {}) =>
  (rows || []).map((row) => {
    const matchedKeywords =
      Array.isArray(row.matchedKeywords) && row.matchedKeywords.length
        ? row.matchedKeywords
        : matchKeywordsInText(row.content || "", queries || []);
    const matchedPhrases =
      Array.isArray(row.matchedPhrases) && row.matchedPhrases.length
        ? row.matchedPhrases
        : matchMasterPhrases(row.content || "", {
            categoryIds,
            phrases: matchedKeywords,
          });
    const matchedCategoryIds = resolveMatchedCategoryIds(
      row.content || "",
      matchedKeywords,
      {
        preferredCategoryIds: categoryIds,
        existingIds:
          Array.isArray(row.matchedCategoryIds) && row.matchedCategoryIds.length
            ? row.matchedCategoryIds
            : null,
      }
    );
    return { ...row, matchedKeywords, matchedPhrases, matchedCategoryIds };
  });

const buildActorInputPreview = (spec = {}) => {
  const mapped = buildActorInput(spec);
  return {
    actorId: ACTOR_ID,
    actorUrl: ACTOR_URL,
    inputPreview: {
      mode: mapped.input.mode,
      search: mapped.input.search || null,
      postUrls: mapped.input.postUrls || null,
      postedLimit: mapped.input.postedLimit || null,
      sortBy: mapped.input.sortBy || null,
      maxPosts: mapped.input.maxPosts || null,
    },
    note: "Preview of Actor input mapping (no LinkedIn cookies).",
  };
};

const getUsageStatus = async ({
  credential,
  forceRefresh = false,
  apifyClient,
  fetchImpl,
} = {}) => {
  const hasToken = Boolean(extractToken(credential));
  if (!hasToken && !apifyClient) {
    return {
      available: false,
      connected: false,
      reason: "Connect an Apify API token to load usage status.",
      free: null,
      paid: null,
      actorId: ACTOR_ID,
      actorUrl: ACTOR_URL,
      pricingModel: ACTOR_PRICING.model,
      allowanceNote: ACTOR_PRICING.note,
    };
  }
  try {
    const client =
      apifyClient ||
      createApifyClient({ token: extractToken(credential), fetchImpl });
    const cacheKey = credential?.id || "anon";
    // Must await — a bare `return fetchUsageStatus(...)` lets async 401
    // rejections escape the try/catch and surface as OpsAi HTTP 401 → logout.
    return await fetchUsageStatus(client, { forceRefresh, cacheKey });
  } catch (err) {
    if (err instanceof AppError) {
      return {
        available: false,
        connected: false,
        reason: err.message,
        code: err.code,
        free: null,
        paid: null,
        actorId: ACTOR_ID,
        actorUrl: ACTOR_URL,
        provider: "apify",
      };
    }
    return {
      available: false,
      connected: hasToken,
      reason: "Apify usage status unavailable.",
      free: null,
      paid: null,
      actorId: ACTOR_ID,
      actorUrl: ACTOR_URL,
      provider: "apify",
    };
  }
};

const prepareEntitlement = async (client, spec) => {
  const usage = await fetchUsageStatus(client, {
    forceRefresh: true,
    cacheKey: spec.credential?.id || "anon",
  });
  const gate = assertBillingModeAllowed(usage, spec.billingMode);
  return { usage, gate };
};

const search = async (spec = {}) => {
  const client = resolveClient(spec);
  const { usage, gate } = await prepareEntitlement(client, spec);

  // Validate actor exists (capability check) — injectable mock may skip hard fail.
  try {
    await client.getActor();
  } catch (err) {
    if (err?.code === "LINKEDIN_LEAD_APIFY_CREDENTIAL_INVALID") throw err;
    throw new AppError(
      "Apify LinkedIn post scraper Actor is unavailable.",
      502,
      "LINKEDIN_LEAD_APIFY_ACTOR_UNAVAILABLE"
    );
  }

  const queries = Array.isArray(spec.queries) ? spec.queries : [];
  const searchStrategy = String(spec.searchStrategy || "existing")
    .trim()
    .toLowerCase();
  // Buyer Priority: one phrase per Actor search so early noisy OR batches cannot
  // dominate the raw-post budget before stronger procurement queries run.
  const batchSize =
    searchStrategy === "buyer_priority"
      ? 1
      : Math.min(Math.max(Number(spec.queryBatchSize) || 5, 1), 10);
  const plan = chunkQueries(queries, batchSize);
  // maxResults here is the effective final output target (may be > configured
  // when leadLimitMode=per_category). Cap raw collection separately.
  const finalCap = Math.min(Math.max(Number(spec.maxResults) || 25, 1), 500);
  const configuredMaxLeads = Math.min(
    Math.max(Number(spec.configuredMaxLeads) || finalCap, 1),
    100
  );
  const leadLimitMode =
    String(spec.leadLimitMode || "total").toLowerCase() === "per_category"
      ? "per_category"
      : "total";
  const applyBuyerFilter = shouldApplyBuyerFilter(spec.operation);
  const targetGenuineLeads =
    spec.targetGenuineLeads != null && Number(spec.targetGenuineLeads) > 0
      ? Math.min(Math.round(Number(spec.targetGenuineLeads)), finalCap)
      : null;
  const enableExtendedWindow = spec.enableExtendedPublicationWindow === true;
  const extendedPublicationPeriod =
    spec.extendedPublicationPeriod || "past-week";

  // Free mode: serialize batches and decrement shared maxTotalChargeUsd so
  // concurrent runs cannot collectively exceed the included allowance.
  const freeMode = gate.mode === "free";
  let remainingChargeUsd =
    gate.maxTotalChargeUsd != null && Number.isFinite(gate.maxTotalChargeUsd)
      ? Number(gate.maxTotalChargeUsd)
      : null;
  const minCharge =
    ACTOR_PRICING.events.actorStartUsd + ACTOR_PRICING.events.datasetItemUsd;

  // Shared cross-branch reservation (estimated). Provider limits remain authoritative.
  let sharedReservation = null;
  let estimatedConsumedUsd = 0;
  try {
    const reserveAmount =
      remainingChargeUsd != null
        ? Math.min(remainingChargeUsd, minCharge * Math.max(1, plan.batchCount))
        : minCharge * Math.max(1, Math.min(plan.batchCount, 10));
    sharedReservation = await reserveApifyBudget({
      workspaceId: spec.workspaceId,
      credentialId: spec.credential?.id || spec.credentialId,
      workflowRunId: spec.workflowRunId || "",
      amountUsd: reserveAmount,
      availableUsd: remainingChargeUsd,
    });
    if (sharedReservation && sharedReservation.ok === false) {
      throw new AppError(
        sharedReservation.reason ||
          "Shared Apify budget reservation would exceed the estimated allowance.",
        402,
        sharedReservation.code || "APIFY_SHARED_BUDGET_EXCEEDED"
      );
    }
  } catch (err) {
    if (err?.code === "APIFY_SHARED_BUDGET_EXCEEDED") throw err;
    /* reservation optional when table/context missing */
  }

  // Over-fetch raw posts modestly so qualification/dedupe can still fill finalCap.
  // Never treat finalCap as an unlimited provider fetch allowance.
  // Do NOT auto-inflate beyond finalCap×2 — premature stop is diagnosed via stopReason.
  const rawBudget = Math.min(
    Math.max(finalCap * (applyBuyerFilter ? 2 : 1), finalCap),
    500
  );

  // Distribute per-batch maxItems so early queries cannot alone consume the
  // global result budget (later keyword batches still execute). Queries should
  // already be category-interleaved by the search planner.
  const batchCount = Math.max(1, plan.batchCount || plan.batches.length || 1);
  const basePerBatch = Math.max(2, Math.ceil(rawBudget / batchCount));
  let remainingItemBudget = rawBudget;
  let stopReason = "completed";
  let accumulatedForTarget = [];
  const serializeBatches =
    freeMode ||
    searchStrategy === "buyer_priority" ||
    targetGenuineLeads != null;

  const batchRun = await runBatches({
    batches: plan.batches,
    concurrency: serializeBatches
      ? 1
      : Math.min(Number(spec.concurrency) || 1, 2),
    signal: spec.signal,
    onBatch: async (batch) => {
      if (stopReason === "genuine_target_reached") {
        return {
          queryCount: batch.queries.length,
          rows: [],
          runId: null,
          status: "SKIPPED_GENUINE_TARGET",
          partial: false,
          skipped: true,
        };
      }
      if (remainingChargeUsd != null && remainingChargeUsd < minCharge) {
        stopReason = "budget_exhausted";
        throw new AppError(
          "Free Apify allowance would be exceeded by additional query batches. Remaining queries were not executed.",
          402,
          "LINKEDIN_LEAD_APIFY_FREE_EXHAUSTED"
        );
      }
      if (remainingItemBudget <= 0) {
        stopReason =
          stopReason === "genuine_target_reached"
            ? stopReason
            : "raw_post_budget_reached";
        return {
          queryCount: batch.queries.length,
          rows: [],
          runId: null,
          status: "SKIPPED_BUDGET",
          partial: false,
          skipped: true,
        };
      }
      const batchMaxItems = Math.min(
        remainingItemBudget,
        Math.max(basePerBatch, 1)
      );
      const mapped = buildActorInput({
        ...spec,
        queries: batch.queries,
        operation: spec.operation,
        maxResults: batchMaxItems,
        searchStrategy: spec.searchStrategy,
      });
      const batchCap =
        remainingChargeUsd != null ? remainingChargeUsd : gate.maxTotalChargeUsd;
      const collected = await runActorAndCollect(client, {
        input: mapped.input,
        maxItems: batchMaxItems,
        maxTotalChargeUsd: batchCap,
        signal: spec.signal,
        timeoutSecs: DEFAULT_RUN.timeoutSecs,
        idempotencyKey: spec.idempotencyKey
          ? `${spec.idempotencyKey}:${batch.batchIndex}`
          : undefined,
      });
      const mappedRows = mapApifyItems(collected.items);
      remainingItemBudget = Math.max(
        0,
        remainingItemBudget - mappedRows.length
      );
      if (remainingChargeUsd != null) {
        const estimated =
          ACTOR_PRICING.events.actorStartUsd +
          Math.max(1, collected.items?.length || 0) *
            ACTOR_PRICING.events.datasetItemUsd;
        remainingChargeUsd = Math.max(0, remainingChargeUsd - estimated);
        estimatedConsumedUsd += estimated;
      } else {
        estimatedConsumedUsd +=
          ACTOR_PRICING.events.actorStartUsd +
          Math.max(1, collected.items?.length || 0) *
            ACTOR_PRICING.events.datasetItemUsd;
      }
      if (targetGenuineLeads && applyBuyerFilter && mappedRows.length) {
        accumulatedForTarget = accumulatedForTarget.concat(mappedRows);
        const prelim = filterBuyerRelevance(
          enrichMatches(accumulatedForTarget, queries, {
            categoryIds: spec.categoryIds,
          }),
          {
            sortBy: spec.sortBy,
            operation: spec.operation,
            categoryIds: spec.categoryIds,
            maxResults: finalCap,
            qualificationMode: spec.qualificationMode,
          }
        );
        const genuineCount = prelim.rows.filter(
          (r) => r.qualifiedLead === true
        ).length;
        if (genuineCount >= targetGenuineLeads) {
          stopReason = "genuine_target_reached";
          remainingItemBudget = 0;
        }
      }
      return {
        queryCount: batch.queries.length,
        rows: mappedRows,
        runId: collected.runId,
        status: collected.status,
        partial: collected.partial,
        actorSearch: mapped.input.search || null,
      };
    },
  });

  let rawRows = batchRun.succeeded.flatMap((s) => s.value?.rows || []);
  let extendedWindowMeta = {
    enabled: enableExtendedWindow,
    triggered: false,
    publicationPeriod: extendedPublicationPeriod,
    batchesRun: 0,
    rawPostsAdded: 0,
  };

  // Optional extended publication window (default OFF). Only when genuine target
  // not reached and approved charge/raw budgets remain. No automatic paid fallback.
  if (
    enableExtendedWindow &&
    applyBuyerFilter &&
    targetGenuineLeads &&
    stopReason !== "genuine_target_reached" &&
    remainingItemBudget > 0 &&
    (remainingChargeUsd == null || remainingChargeUsd >= minCharge)
  ) {
    const prelimForExtend = filterBuyerRelevance(
      enrichMatches(rawRows, queries, { categoryIds: spec.categoryIds }),
      {
        sortBy: spec.sortBy,
        operation: spec.operation,
        categoryIds: spec.categoryIds,
        maxResults: finalCap,
        qualificationMode: spec.qualificationMode,
      }
    );
    const genuineSoFar = prelimForExtend.rows.filter(
      (r) => r.qualifiedLead === true
    ).length;
    if (genuineSoFar < targetGenuineLeads) {
      extendedWindowMeta.triggered = true;
      const seenUrls = new Set(
        rawRows
          .map((r) => String(r.sourcePostUrl || r.url || "").trim().toLowerCase())
          .filter(Boolean)
      );
      const extendPlan = chunkQueries(queries, batchSize);
      const extendRun = await runBatches({
        batches: extendPlan.batches,
        concurrency: 1,
        signal: spec.signal,
        onBatch: async (batch) => {
          if (remainingItemBudget <= 0) {
            return {
              queryCount: batch.queries.length,
              rows: [],
              skipped: true,
              status: "SKIPPED_BUDGET",
            };
          }
          if (remainingChargeUsd != null && remainingChargeUsd < minCharge) {
            stopReason = "budget_exhausted";
            return {
              queryCount: batch.queries.length,
              rows: [],
              skipped: true,
              status: "SKIPPED_BUDGET",
            };
          }
          const batchMaxItems = Math.min(
            remainingItemBudget,
            Math.max(basePerBatch, 1)
          );
          const mapped = buildActorInput({
            ...spec,
            queries: batch.queries,
            operation: spec.operation,
            maxResults: batchMaxItems,
            searchStrategy: spec.searchStrategy,
            publicationPeriod: extendedPublicationPeriod,
          });
          const batchCap =
            remainingChargeUsd != null
              ? remainingChargeUsd
              : gate.maxTotalChargeUsd;
          const collected = await runActorAndCollect(client, {
            input: mapped.input,
            maxItems: batchMaxItems,
            maxTotalChargeUsd: batchCap,
            signal: spec.signal,
            timeoutSecs: DEFAULT_RUN.timeoutSecs,
            idempotencyKey: spec.idempotencyKey
              ? `${spec.idempotencyKey}:ext:${batch.batchIndex}`
              : undefined,
          });
          const mappedRows = mapApifyItems(collected.items).filter((row) => {
            const url = String(row.sourcePostUrl || row.url || "")
              .trim()
              .toLowerCase();
            if (url && seenUrls.has(url)) return false;
            if (url) seenUrls.add(url);
            return true;
          });
          remainingItemBudget = Math.max(
            0,
            remainingItemBudget - (collected.items?.length || 0)
          );
          const estimated =
            ACTOR_PRICING.events.actorStartUsd +
            Math.max(1, collected.items?.length || 0) *
              ACTOR_PRICING.events.datasetItemUsd;
          estimatedConsumedUsd += estimated;
          if (remainingChargeUsd != null) {
            remainingChargeUsd = Math.max(0, remainingChargeUsd - estimated);
          }
          extendedWindowMeta.batchesRun += 1;
          extendedWindowMeta.rawPostsAdded += mappedRows.length;
          rawRows = rawRows.concat(mappedRows);
          if (targetGenuineLeads) {
            const prelim = filterBuyerRelevance(
              enrichMatches(rawRows, queries, {
                categoryIds: spec.categoryIds,
              }),
              {
                sortBy: spec.sortBy,
                operation: spec.operation,
                categoryIds: spec.categoryIds,
                maxResults: finalCap,
                qualificationMode: spec.qualificationMode,
              }
            );
            if (
              prelim.rows.filter((r) => r.qualifiedLead === true).length >=
              targetGenuineLeads
            ) {
              stopReason = "genuine_target_reached";
              remainingItemBudget = 0;
            }
          }
          return {
            queryCount: batch.queries.length,
            rows: mappedRows,
            runId: collected.runId,
            status: collected.status,
            partial: collected.partial,
            actorSearch: mapped.input.search || null,
            extendedWindow: true,
          };
        },
      });
      batchRun.extended = {
        coverage: extendRun.coverage,
        failed: extendRun.failed,
      };
    }
  }

  if (
    !rawRows.length &&
    batchRun.failed.length &&
    batchRun.coverage.completedBatches === 0
  ) {
    const first = batchRun.failed[0]?.error;
    try {
      if (sharedReservation?.reservationId) {
        await reconcileApifyBudget({
          reservationId: sharedReservation.reservationId,
          consumedUsd: estimatedConsumedUsd,
          release: true,
        });
      }
    } catch {
      /* ignore */
    }
    throw new AppError(
      first?.message || "All Apify query batches failed.",
      first?.status || 502,
      first?.code || "LINKEDIN_LEAD_APIFY_RUN_FAILED"
    );
  }

  const enriched = enrichMatches(rawRows, queries, {
    categoryIds: spec.categoryIds,
  });
  const deduped = dedupeRows(enriched);
  const filtered = filterBuyerRelevance(deduped.rows, {
    sortBy: spec.sortBy,
    operation: spec.operation,
    categoryIds: spec.categoryIds,
    maxResults: finalCap,
    qualificationMode: spec.qualificationMode,
  });
  const limited = applyBuyerFilter
    ? filtered.rows
    : deduped.rows.slice(0, finalCap);

  try {
    if (sharedReservation?.reservationId) {
      await reconcileApifyBudget({
        reservationId: sharedReservation.reservationId,
        consumedUsd: estimatedConsumedUsd,
        release: false,
      });
    }
  } catch {
    /* reconcile best-effort */
  }

  const categoryRawPostCounts = {};
  const categoryQualifiedCounts = {};
  for (const row of enriched) {
    for (const id of row.matchedCategoryIds || []) {
      categoryRawPostCounts[id] = (categoryRawPostCounts[id] || 0) + 1;
    }
  }
  for (const row of limited) {
    for (const id of row.matchedCategoryIds || []) {
      categoryQualifiedCounts[id] =
        (categoryQualifiedCounts[id] || 0) + 1;
    }
  }

  const collectedAt = new Date().toISOString();
  const items = normalizeLeadItems(limited, {
    provider: "apify",
    operation: spec.operation,
    resource: spec.resource || "lead",
    queries,
    categoryIds: spec.categoryIds,
    collectedAt,
    fixture: false,
  });

  if (items.length < finalCap && stopReason === "completed") {
    stopReason =
      remainingItemBudget <= 0
        ? "raw_post_budget_reached"
        : "insufficient_qualified_leads";
  }

  clearUsageCache(spec.credential?.id);

  return {
    items,
    paging: {
      hasMore: Boolean(batchRun.coverage?.hasMore),
      after: null,
      returned: items.length,
      continuation: batchRun.coverage?.continuation || null,
    },
    providerMeta: {
      provider: "apify",
      mode: "apify_live",
      liveCollection: true,
      billingMode: gate.mode,
      actorId: ACTOR_ID,
      actorUrl: ACTOR_URL,
      pricingModel: ACTOR_PRICING.model,
      sortBy: spec.sortBy || "recent",
      selectedKeywords: queries,
      queriesExecuted: plan.totalQueries,
      coverage: {
        ...batchRun.coverage,
        totalQueries: plan.totalQueries,
        batchSize: plan.batchSize,
        batchCount: plan.batchCount,
        perBatchItemBudget: basePerBatch,
      },
      rawPostsRetrieved: rawRows.length,
      rawPostsFetched: rawRows.length,
      qualifiedPosts: limited.length,
      duplicateMerges: deduped.duplicateMerges,
      stopReason,
      searchStrategy,
      targetGenuineLeads,
      actualGenuineLeads: limited.filter((r) => r.qualifiedLead === true).length,
      targetReached:
        targetGenuineLeads != null
          ? limited.filter((r) => r.qualifiedLead === true).length >=
            targetGenuineLeads
          : null,
      targetShortfall:
        targetGenuineLeads != null
          ? Math.max(
              0,
              targetGenuineLeads -
                limited.filter((r) => r.qualifiedLead === true).length
            )
          : null,
      extendedPublicationWindow: extendedWindowMeta,
      sharedBudget: sharedReservation
        ? {
            reservationId: sharedReservation.reservationId || null,
            ephemeral: sharedReservation.ephemeral === true,
            skipped: sharedReservation.skipped === true,
            limitation: sharedReservation.limitation || null,
            estimatedConsumedUsd,
          }
        : null,
      leadLimit: {
        leadLimitMode,
        configuredMaxLeads,
        effectiveMaxOutput: finalCap,
        categorySearchTargets: spec.categorySearchTargets || {},
        categoryRawPostCounts,
        categoryQualifiedCounts,
        rawPostsFetched: rawRows.length,
        qualifiedPosts: limited.length,
        rawFetchBudget: rawBudget,
        rawPostLimit: rawBudget,
        maxLeads: finalCap,
        targetGenuineLeads,
      },
      relevance: applyBuyerFilter
        ? {
            ...filtered.diagnostics,
            finalResultCount: items.length,
          }
        : { applied: false, finalResultCount: items.length },
      partialErrors: batchRun.failed,
      usageSnapshot: {
        refreshedAt: usage.refreshedAt,
        freePlan: usage.freePlan,
        freeRemainingUsd: usage.free?.remainingUsd ?? null,
        paidRemainingUsd: usage.paid?.remainingUsd ?? null,
      },
      message:
        items.length === 0
          ? applyBuyerFilter
            ? "No buyer-intent opportunities matched after relevance filtering."
            : "Apify returned no matching posts for the selected queries."
          : "Results from Apify LinkedIn post search scraper.",
    },
  };
};

const getPostDetails = async (spec = {}) => {
  if (!spec.postUrl && !spec.postId) {
    throw new AppError(
      "Provide a LinkedIn post URL for Get Post Details.",
      400,
      "LINKEDIN_LEAD_POST_REQUIRED"
    );
  }
  const client = resolveClient(spec);
  const { usage, gate } = await prepareEntitlement(client, spec);
  const mapped = buildActorInput({
    operation: "get_post_details",
    postUrl: spec.postUrl,
    postId: spec.postId,
    maxResults: 1,
  });
  const collected = await runActorAndCollect(client, {
    input: mapped.input,
    maxItems: 5,
    maxTotalChargeUsd: gate.maxTotalChargeUsd,
    signal: spec.signal,
  });
  const rows = mapApifyItems(collected.items);
  if (!rows.length) {
    throw new AppError(
      collected.partial
        ? "Apify run ended without post details (partial/timeout)."
        : "Apify did not return details for this LinkedIn post.",
      collected.partial ? 502 : 404,
      collected.partial
        ? "LINKEDIN_LEAD_APIFY_RUN_FAILED"
        : "LINKEDIN_LEAD_POST_NOT_FOUND"
    );
  }
  const items = normalizeLeadItems(rows.slice(0, 1), {
    provider: "apify",
    operation: "get_post_details",
    resource: "post",
    queries: [],
    collectedAt: new Date().toISOString(),
    fixture: false,
  });
  clearUsageCache(spec.credential?.id);
  return {
    items,
    paging: { hasMore: false, after: null, returned: items.length },
    providerMeta: {
      provider: "apify",
      mode: "apify_live",
      liveCollection: true,
      billingMode: gate.mode,
      actorId: ACTOR_ID,
      runId: collected.runId,
      usageSnapshot: {
        refreshedAt: usage.refreshedAt,
        freePlan: usage.freePlan,
      },
    },
  };
};

module.exports = {
  id: "apify",
  ACTOR,
  ACTOR_ID,
  ACTOR_URL,
  ACTOR_PRICING,
  buildActorInputPreview,
  search,
  getPostDetails,
  getUsageStatus,
  extractToken,
  createApifyClient,
  clearUsageCache,
};
