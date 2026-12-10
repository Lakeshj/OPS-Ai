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
  softFailOnActorError = true,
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

  let started;
  try {
    started = await client.startRun(input, {
      timeoutSecs,
      memoryMbytes,
      maxItems,
      maxTotalChargeUsd,
      signal,
    });
  } catch (err) {
    // Fatal auth / credential failures must not soft-succeed as partial enrichment.
    if (
      err?.code === "LINKEDIN_LEAD_APIFY_CREDENTIAL_INVALID" ||
      err?.code === "LINKEDIN_LEAD_APIFY_PERMISSION_DENIED"
    ) {
      throw new AppError(
        err.message || "Apify credentials are invalid.",
        err.statusCode || 400,
        err.code === "LINKEDIN_LEAD_APIFY_PERMISSION_DENIED"
          ? "DATA_ENRICHMENT_APIFY_PERMISSION_DENIED"
          : "DATA_ENRICHMENT_APIFY_CREDENTIAL_INVALID"
      );
    }
    throw err;
  }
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
        if (softFailOnActorError !== false) {
          return {
            runId,
            status: "TIMED-OUT",
            datasetId: null,
            items: [],
            empty: true,
            actorFailed: true,
            failureReason: "Apify enrichment run timed out.",
            failureCode: "DATA_ENRICHMENT_APIFY_TIMEOUT",
          };
        }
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

  // Optional company/profile enrichment must not abort the whole workflow when
  // the Actor FAILS (e.g. LinkedIn blocks → statusMessage about residential
  // proxies). Callers that need hard-fail can set softFailOnActorError=false.
  const softFail = softFailOnActorError !== false;

  if (status === "FAILED") {
    const message =
      runData.statusMessage || "Apify enrichment Actor failed.";
    if (!softFail) {
      throw new AppError(message, 502, "DATA_ENRICHMENT_APIFY_RUN_FAILED");
    }
    return {
      runId,
      status,
      datasetId: runData.defaultDatasetId || null,
      items: [],
      empty: true,
      actorFailed: true,
      failureReason: message,
      failureCode: "DATA_ENRICHMENT_APIFY_RUN_FAILED",
    };
  }
  if (status === "ABORTED") {
    // User cancellation is never a soft success.
    if (signal?.aborted) {
      throw new AppError(
        "Apify enrichment run was cancelled.",
        499,
        "DATA_ENRICHMENT_APIFY_CANCELLED"
      );
    }
    // Provider-side abort on optional enrichment: soft-fail and preserve leads.
    if (!softFail) {
      throw new AppError(
        "Apify enrichment run was aborted by the provider.",
        502,
        "DATA_ENRICHMENT_APIFY_ABORTED"
      );
    }
    return {
      runId,
      status,
      datasetId: runData.defaultDatasetId || null,
      items: [],
      empty: true,
      actorFailed: true,
      failureReason: "Apify enrichment run was aborted by the provider.",
      failureCode: "DATA_ENRICHMENT_APIFY_ABORTED",
    };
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
