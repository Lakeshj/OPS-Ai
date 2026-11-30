/**
 * Generic Apify actor start → poll → dataset items.
 * Independent of the LinkedIn Actor input mapper.
 */

const AppError = require("../../utils/AppError");

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AppError("Apify run cancelled.", 499, "LEAD_DISCOVERY_APIFY_CANCELLED"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AppError("Apify run cancelled.", 499, "LEAD_DISCOVERY_APIFY_CANCELLED"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });

const TERMINAL = new Set([
  "SUCCEEDED",
  "FAILED",
  "ABORTED",
  "TIMED-OUT",
  "TIMED_OUT",
]);

const runActorAndCollect = async (
  client,
  { input, maxItems, maxTotalChargeUsd, signal, maxPollMs = 120000, pollIntervalMs = 1500 } = {}
) => {
  const start = await client.startRun(input, {
    maxItems,
    maxTotalChargeUsd,
    signal,
  });
  const runData = start.body?.data || start.body || {};
  const runId = runData.id;
  if (!runId) {
    throw new AppError(
      "Apify did not return a run id.",
      502,
      "LEAD_DISCOVERY_APIFY_API_ERROR"
    );
  }
  const deadline = Date.now() + maxPollMs;
  let current = runData;
  while (!TERMINAL.has(String(current.status || "").toUpperCase())) {
    if (Date.now() > deadline) {
      try {
        await client.abortRun(runId, { signal });
      } catch (_) {
        /* ignore */
      }
      throw new AppError(
        "Apify run timed out.",
        408,
        "LEAD_DISCOVERY_APIFY_TIMEOUT"
      );
    }
    await sleep(pollIntervalMs, signal);
    const polled = await client.getRun(runId, { signal });
    current = polled.body?.data || polled.body || {};
  }
  const status = String(current.status || "").toUpperCase();
  if (status !== "SUCCEEDED") {
    throw new AppError(
      `Apify run ended with status ${status}.`,
      502,
      "LEAD_DISCOVERY_APIFY_RUN_FAILED"
    );
  }
  const datasetId = current.defaultDatasetId;
  if (!datasetId) return { runId, items: [] };
  const page = await client.listDatasetItems(datasetId, {
    offset: 0,
    limit: Math.min(Number(maxItems) || 100, 250),
    signal,
  });
  const items = Array.isArray(page.body) ? page.body : page.body?.items || [];
  return { runId, status, items, datasetId };
};

module.exports = { runActorAndCollect };
