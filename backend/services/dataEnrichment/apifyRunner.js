/**
 * Generic Apify run helper for Data Enrichment (independent of LinkedIn post-search validator).
 */

const AppError = require("../../utils/AppError");
const {
  createApifyClient,
  extractToken,
} = require("../linkedinLeadDiscovery/apify/client");
const { DEFAULT_RUN } = require("../linkedinLeadDiscovery/apify/constants");

const TERMINAL = new Set([
  "SUCCEEDED",
  "FAILED",
  "ABORTED",
  "TIMED-OUT",
  "TIMED_OUT",
]);

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        new AppError("Apify run cancelled.", 499, "DATA_ENRICHMENT_APIFY_CANCELLED")
      );
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new AppError("Apify run cancelled.", 499, "DATA_ENRICHMENT_APIFY_CANCELLED")
      );
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });

const runEnrichmentActor = async ({
  credential,
  actorId,
  input,
  maxItems = 5,
  maxTotalChargeUsd = null,
  memoryMbytes = 1024,
  timeoutSecs = DEFAULT_RUN.timeoutSecs,
  fetchImpl = null,
  signal = null,
}) => {
  const token = extractToken(credential);
  if (!token) {
    throw new AppError(
      "Select an Apify credential to run enrichment.",
      400,
      "DATA_ENRICHMENT_APIFY_CREDENTIAL_REQUIRED"
    );
  }
  if (input && Object.prototype.hasOwnProperty.call(input, "cookie")) {
    throw new AppError(
      "LinkedIn session cookies are not supported for Data Enrichment.",
      400,
      "DATA_ENRICHMENT_APIFY_INPUT_INVALID"
    );
  }

  const client = createApifyClient({
    token,
    fetchImpl: fetchImpl || fetch,
    actorId,
  });

  const started = await client.startRun(input, {
    timeoutSecs,
    memoryMbytes,
    maxItems,
    maxTotalChargeUsd,
    signal,
  });
  let runData = started.body?.data || started.body;
  if (!runData?.id) {
    throw new AppError(
      "Apify Actor run did not return a run id.",
      502,
      "DATA_ENRICHMENT_APIFY_RUN_FAILED"
    );
  }

  const runId = runData.id;
  const startedAt = Date.now();
  let status = String(runData.status || "RUNNING").toUpperCase();
  const abortActor = async () => {
    try {
      await client.abortRun(runId);
    } catch (_) {
      /* ignore */
    }
  };
  const onCancel = () => {
    void abortActor();
  };
  if (signal) signal.addEventListener("abort", onCancel, { once: true });
  try {
    while (!TERMINAL.has(status)) {
      if (signal?.aborted) {
        await abortActor();
        throw new AppError(
          "Apify run cancelled.",
          499,
          "DATA_ENRICHMENT_APIFY_CANCELLED"
        );
      }
      if (Date.now() - startedAt > DEFAULT_RUN.maxPollMs) {
        await abortActor();
        throw new AppError(
          "Apify enrichment run timed out.",
          408,
          "DATA_ENRICHMENT_APIFY_TIMEOUT"
        );
      }
      await sleep(DEFAULT_RUN.pollIntervalMs, signal);
      const polled = await client.getRun(runId, { signal });
      runData = polled.body?.data || polled.body;
      status = String(runData.status || "").toUpperCase();
    }
  } finally {
    if (signal) signal.removeEventListener("abort", onCancel);
  }

  if (status === "FAILED") {
    throw new AppError(
      runData.statusMessage || "Apify enrichment Actor failed.",
      502,
      "DATA_ENRICHMENT_APIFY_RUN_FAILED"
    );
  }
  if (status === "ABORTED") {
    throw new AppError(
      "Apify enrichment run was aborted.",
      499,
      "DATA_ENRICHMENT_APIFY_CANCELLED"
    );
  }

  const datasetId = runData.defaultDatasetId || null;
  if (!datasetId) {
    return { runId, status, datasetId: null, items: [], empty: true };
  }
  const page = await client.listDatasetItems(datasetId, {
    offset: 0,
    limit: Math.max(1, maxItems),
    signal,
  });
  const items = page.body?.data?.items || page.body?.items || page.body || [];
  const list = Array.isArray(items) ? items : [];
  return {
    runId,
    status,
    datasetId,
    items: list,
    empty: !list.length,
  };
};

module.exports = {
  runEnrichmentActor,
  extractToken,
  createApifyClient,
};
