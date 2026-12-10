/**
 * Apify Actor run lifecycle: start → poll → dataset pagination → abort.
 * Short-lived idempotency cache avoids duplicate runs on immediate retries.
 * Compatible search reuse + in-process/DB coalescing (M13.2.14A.1).
 */

const crypto = require("node:crypto");
const AppError = require("../../../utils/AppError");
const { DEFAULT_RUN } = require("./constants");
const { validateActorInput } = require("./inputMapper");
const {
  buildSearchReuseKey,
  getReusableSearch,
  putReusableSearch,
  coalesceSearchExecution,
  DEFAULT_TTL_MS: SEARCH_REUSE_TTL_MS,
} = require("./searchReuseCache");
const {
  claimSearchInflight,
  attachApifyRunId,
  completeSearchInflight,
  waitForAttachedRunId,
} = require("./searchCoalesceStore");

const recentRuns = new Map();
const IDEMPOTENCY_TTL_MS = 2 * 60 * 1000;

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        new AppError(
          "Apify run cancelled.",
          499,
          "LINKEDIN_LEAD_APIFY_CANCELLED"
        )
      );
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new AppError(
          "Apify run cancelled.",
          499,
          "LINKEDIN_LEAD_APIFY_CANCELLED"
        )
      );
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });

const hashInput = (actorId, input, maxItems) =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify({ actorId, input, maxItems }))
    .digest("hex")
    .slice(0, 32);

const TERMINAL = new Set([
  "SUCCEEDED",
  "FAILED",
  "ABORTED",
  "TIMED-OUT",
  "TIMED_OUT",
]);

const collectDatasetItems = async (
  client,
  datasetId,
  { maxItems, pageSize, signal, timing }
) => {
  const items = [];
  let offset = 0;
  let total = null;
  while (true) {
    const page = await client.listDatasetItems(datasetId, {
      offset,
      limit: pageSize,
      signal,
    });
    if (timing) timing.pagesFetched += 1;
    const rows = Array.isArray(page.body)
      ? page.body
      : Array.isArray(page.body?.data)
        ? page.body.data
        : Array.isArray(page.body?.items)
          ? page.body.items
          : [];
    items.push(...rows);
    const count = rows.length;
    if (typeof page.body?.total === "number") total = page.body.total;
    if (count < pageSize) break;
    offset += count;
    if (maxItems != null && items.length >= maxItems) break;
    if (total != null && offset >= total) break;
  }
  return maxItems != null ? items.slice(0, Math.max(1, Number(maxItems))) : items;
};

const runActorAndCollect = async (
  client,
  {
    input,
    maxItems,
    maxTotalChargeUsd,
    signal,
    timeoutSecs = DEFAULT_RUN.timeoutSecs,
    memoryMbytes = DEFAULT_RUN.memoryMbytes,
    pollIntervalMs = DEFAULT_RUN.pollIntervalMs,
    maxPollMs = DEFAULT_RUN.maxPollMs,
    pageSize = DEFAULT_RUN.datasetPageSize,
    idempotencyKey,
    workspaceId = "",
  } = {}
) => {
  // Fail locally before Apify accepts/charges an invalid payload.
  validateActorInput(input);

  const key =
    idempotencyKey ||
    hashInput(client.actorId, input, maxItems);
  const cached = recentRuns.get(key);

  const searchReuseKey =
    input?.mode === "post-search" && input?.search
      ? buildSearchReuseKey({
          credentialId: client.tokenFingerprint || "",
          actorId: client.actorId,
          search: input.search,
          postedLimit: input.postedLimit,
          sortBy: input.sortBy,
          maxItems,
          workspaceId: workspaceId || client.workspaceId || "",
        })
      : null;
  const reusedSearch = searchReuseKey
    ? getReusableSearch(searchReuseKey, { ttlMs: SEARCH_REUSE_TTL_MS })
    : null;
  if (reusedSearch && Array.isArray(reusedSearch.items)) {
    return {
      runId: reusedSearch.runId,
      status: reusedSearch.status || "SUCCEEDED",
      datasetId: reusedSearch.datasetId || null,
      items: reusedSearch.items.slice(
        0,
        maxItems != null ? Math.max(1, Number(maxItems)) : undefined
      ),
      partial: false,
      empty: !reusedSearch.items.length,
      totalReturned: reusedSearch.items.length,
      newlyStartedActor: false,
      timing: {
        actorStartMs: 0,
        actorPollMs: 0,
        datasetFetchMs: 0,
        pagesFetched: 0,
        reusedExistingRun: true,
        coalesced: false,
        reuseSource: "search_cache",
        totalMs: 0,
      },
    };
  }

  const executeFresh = async () => {
    let dbClaim = { claimed: true, mode: "memory_only" };
    if (searchReuseKey) {
      dbClaim = await claimSearchInflight({
        searchKey: searchReuseKey,
        workspaceId: workspaceId || client.workspaceId || "",
        credentialFingerprint: client.tokenFingerprint || "",
        ttlMs: SEARCH_REUSE_TTL_MS,
      });
      if (!dbClaim.claimed) {
        const attached =
          dbClaim.existing?.apifyRunId
            ? dbClaim.existing
            : await waitForAttachedRunId(searchReuseKey, {
                timeoutMs: Math.min(maxPollMs, 180_000),
              });
        if (attached?.apifyRunId) {
          const existing = await client.getRun(attached.apifyRunId, { signal });
          const runData = existing.body?.data || existing.body;
          let status = String(runData?.status || "").toUpperCase();
          const wallStartedAt = Date.now();
          const timing = {
            actorStartMs: 0,
            actorPollMs: 0,
            datasetFetchMs: 0,
            pagesFetched: 0,
            reusedExistingRun: true,
            coalesced: true,
            reuseSource: "db_inflight_coalesce",
            newlyStartedActor: false,
          };
          const pollStartedAt = Date.now();
          while (!TERMINAL.has(status)) {
            if (signal?.aborted) {
              throw new AppError(
                "Apify run cancelled.",
                499,
                "LINKEDIN_LEAD_APIFY_CANCELLED"
              );
            }
            if (Date.now() - wallStartedAt > maxPollMs) {
              throw new AppError(
                "Apify Actor run timed out while waiting for coalesced completion.",
                408,
                "LINKEDIN_LEAD_APIFY_TIMEOUT"
              );
            }
            await sleep(pollIntervalMs, signal);
            const polled = await client.getRun(attached.apifyRunId, { signal });
            const next = polled.body?.data || polled.body;
            status = String(next?.status || "").toUpperCase();
            runData.defaultDatasetId =
              next?.defaultDatasetId || runData.defaultDatasetId;
          }
          timing.actorPollMs = Date.now() - pollStartedAt;
          if (status === "FAILED") {
            throw new AppError(
              runData.statusMessage ||
                "Apify Actor execution failed. Check Actor logs in Apify Console.",
              502,
              "LINKEDIN_LEAD_APIFY_RUN_FAILED"
            );
          }
          if (status === "ABORTED") {
            if (signal?.aborted) {
              throw new AppError(
                "Apify run cancelled.",
                499,
                "LINKEDIN_LEAD_APIFY_CANCELLED"
              );
            }
            throw new AppError(
              "Apify Actor run was aborted by the provider.",
              502,
              "LINKEDIN_LEAD_APIFY_ABORTED"
            );
          }
          const datasetId =
            runData.defaultDatasetId || attached.datasetId || null;
          const datasetStartedAt = Date.now();
          const trimmed = datasetId
            ? await collectDatasetItems(client, datasetId, {
                maxItems,
                pageSize,
                signal,
                timing,
              })
            : [];
          timing.datasetFetchMs = Date.now() - datasetStartedAt;
          timing.totalMs = Date.now() - wallStartedAt;
          if (searchReuseKey && status === "SUCCEEDED") {
            putReusableSearch(searchReuseKey, {
              runId: attached.apifyRunId,
              items: trimmed,
              status,
              datasetId,
            });
          }
          return {
            runId: attached.apifyRunId,
            status,
            datasetId,
            items: trimmed,
            partial: status !== "SUCCEEDED",
            empty: trimmed.length === 0,
            totalReturned: trimmed.length,
            newlyStartedActor: false,
            timing,
          };
        }
        // Timed out waiting — fall through and attempt own start (budget still applies).
      }
    }

    let runData;
    let startedNew = false;
    try {
      if (cached && Date.now() - cached.at < IDEMPOTENCY_TTL_MS && cached.runId) {
        const existing = await client.getRun(cached.runId, { signal });
        runData = existing.body?.data || existing.body;
      } else {
        const started = await client.startRun(input, {
          timeoutSecs,
          memoryMbytes,
          maxItems,
          maxTotalChargeUsd,
          signal,
        });
        runData = started.body?.data || started.body;
        startedNew = true;
        if (!runData?.id) {
          throw new AppError(
            "Apify Actor run did not return a run id.",
            502,
            "LINKEDIN_LEAD_APIFY_RUN_FAILED"
          );
        }
        recentRuns.set(key, { at: Date.now(), runId: runData.id });
      }

      const runId = runData.id;
      if (searchReuseKey && runId) {
        await attachApifyRunId(searchReuseKey, runId, runData.defaultDatasetId || null);
      }

      const wallStartedAt = Date.now();
      const startedAt = wallStartedAt;
      const timing = {
        actorStartMs: startedNew ? null : 0,
        actorPollMs: 0,
        datasetFetchMs: 0,
        pagesFetched: 0,
        reusedExistingRun: !startedNew,
        coalesced: false,
        reuseSource: startedNew ? null : "idempotency",
        newlyStartedActor: startedNew,
        coalesceMode: dbClaim.mode || null,
      };
      let status = String(runData.status || "RUNNING").toUpperCase();
      const pollStartedAt = Date.now();

      while (!TERMINAL.has(status)) {
        if (signal?.aborted) {
          try {
            await client.abortRun(runId, { signal: undefined });
          } catch (_) {
            /* best-effort */
          }
          if (searchReuseKey) {
            await completeSearchInflight(searchReuseKey, {
              status: "cancelled",
              apifyRunId: runId,
              errorCode: "LINKEDIN_LEAD_APIFY_CANCELLED",
            });
          }
          throw new AppError(
            "Apify run cancelled.",
            499,
            "LINKEDIN_LEAD_APIFY_CANCELLED"
          );
        }
        if (Date.now() - startedAt > maxPollMs) {
          try {
            await client.abortRun(runId);
          } catch (_) {
            /* ignore */
          }
          if (searchReuseKey) {
            await completeSearchInflight(searchReuseKey, {
              status: "failed",
              apifyRunId: runId,
              errorCode: "LINKEDIN_LEAD_APIFY_TIMEOUT",
            });
          }
          throw new AppError(
            "Apify Actor run timed out while waiting for completion.",
            408,
            "LINKEDIN_LEAD_APIFY_TIMEOUT"
          );
        }
        await sleep(pollIntervalMs, signal);
        const polled = await client.getRun(runId, { signal });
        runData = polled.body?.data || polled.body;
        status = String(runData.status || "").toUpperCase();
      }

      if (status === "FAILED") {
        if (searchReuseKey) {
          await completeSearchInflight(searchReuseKey, {
            status: "failed",
            apifyRunId: runId,
            errorCode: "LINKEDIN_LEAD_APIFY_RUN_FAILED",
          });
        }
        throw new AppError(
          runData.statusMessage ||
            "Apify Actor execution failed. Check Actor logs in Apify Console.",
          502,
          "LINKEDIN_LEAD_APIFY_RUN_FAILED"
        );
      }
      if (status === "ABORTED") {
        if (searchReuseKey) {
          await completeSearchInflight(searchReuseKey, {
            status: "aborted",
            apifyRunId: runId,
            errorCode: signal?.aborted
              ? "LINKEDIN_LEAD_APIFY_CANCELLED"
              : "LINKEDIN_LEAD_APIFY_ABORTED",
          });
        }
        if (signal?.aborted) {
          throw new AppError(
            "Apify run cancelled.",
            499,
            "LINKEDIN_LEAD_APIFY_CANCELLED"
          );
        }
        throw new AppError(
          "Apify Actor run was aborted by the provider.",
          502,
          "LINKEDIN_LEAD_APIFY_ABORTED"
        );
      }

      timing.actorPollMs = Date.now() - pollStartedAt;

      const datasetId = runData.defaultDatasetId;
      if (!datasetId) {
        if (status === "SUCCEEDED") {
          if (searchReuseKey) {
            await completeSearchInflight(searchReuseKey, {
              status: "succeeded",
              apifyRunId: runId,
              datasetId: null,
            });
          }
          return {
            runId,
            status,
            items: [],
            partial: false,
            empty: true,
            newlyStartedActor: startedNew,
            timing: {
              ...timing,
              totalMs: Date.now() - wallStartedAt,
            },
          };
        }
        throw new AppError(
          "Apify dataset unavailable for this Actor run.",
          502,
          "LINKEDIN_LEAD_APIFY_DATASET_UNAVAILABLE"
        );
      }

      const datasetStartedAt = Date.now();
      const trimmed = await collectDatasetItems(client, datasetId, {
        maxItems,
        pageSize,
        signal,
        timing,
      });
      timing.datasetFetchMs = Date.now() - datasetStartedAt;
      timing.totalMs = Date.now() - wallStartedAt;

      if (searchReuseKey && status === "SUCCEEDED") {
        putReusableSearch(searchReuseKey, {
          runId,
          items: trimmed,
          status,
          datasetId,
        });
        await completeSearchInflight(searchReuseKey, {
          status: "succeeded",
          apifyRunId: runId,
          datasetId,
        });
      }

      try {
        console.log(
          JSON.stringify({
            event: "linkedin_apify_stage_timing",
            at: new Date().toISOString(),
            runId,
            postedLimit: input?.postedLimit || null,
            maxItems: maxItems ?? null,
            itemCount: trimmed.length,
            pagesFetched: timing.pagesFetched,
            reusedExistingRun: timing.reusedExistingRun,
            reuseSource: timing.reuseSource || null,
            newlyStartedActor: startedNew,
            actorPollMs: timing.actorPollMs,
            datasetFetchMs: timing.datasetFetchMs,
            totalMs: timing.totalMs,
          })
        );
      } catch {
        /* ignore */
      }

      return {
        runId,
        status,
        datasetId,
        items: trimmed,
        partial: status !== "SUCCEEDED",
        empty: trimmed.length === 0,
        totalReturned: trimmed.length,
        newlyStartedActor: startedNew,
        timing,
      };
    } catch (err) {
      if (searchReuseKey && dbClaim.claimed) {
        try {
          await completeSearchInflight(searchReuseKey, {
            status: "failed",
            errorCode: err?.code || "LINKEDIN_LEAD_APIFY_RUN_FAILED",
          });
        } catch {
          /* ignore */
        }
      }
      throw err;
    }
  };

  const coalesceKey = searchReuseKey || key;
  const { coalesced, result } = await coalesceSearchExecution(
    coalesceKey,
    executeFresh
  );
  if (coalesced && result) {
    return {
      ...result,
      newlyStartedActor: false,
      timing: {
        ...(result.timing || {}),
        reusedExistingRun: true,
        coalesced: true,
        reuseSource: "inflight_coalesce",
        newlyStartedActor: false,
      },
    };
  }
  return result;
};

const clearIdempotencyCache = () => recentRuns.clear();

module.exports = {
  runActorAndCollect,
  clearIdempotencyCache,
  hashInput,
};
