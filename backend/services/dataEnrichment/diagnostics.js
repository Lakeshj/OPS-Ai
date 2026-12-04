/**
 * Sanitized Data Enrichment PM2 diagnostics (M13.2.2).
 * Never log tokens, emails, phones, or full profile payloads.
 */

const SAFE_KEYS = new Set([
  "runId",
  "nodeId",
  "workspaceId",
  "provider",
  "operation",
  "billingMode",
  "connectionMode",
  "inheritFromNodeId",
  "credentialId",
  "profileDepth",
  "inputCount",
  "outputCount",
  "enriched",
  "skipped",
  "failed",
  "unmatched",
  "review",
  "notProcessed",
  "providerRequests",
  "cacheHit",
  "missingFieldCount",
  "identityStatus",
  "personStatus",
  "companyStatus",
  "reason",
  "code",
  "index",
  "estimatedChargeUsd",
  "httpStatus",
  "actorId",
  "durationMs",
  "processed",
  "remaining",
  "stage",
  "profileActorRuns",
  "companyActorRuns",
  "profileUrls",
  "companyKeys",
  "harvestedCompanyKeys",
  "cacheHits",
  "timing",
  "selectedFieldCount",
  "companyResolvedKey",
  "inputCount",
  "percent",
  "profileActorRunId",
  "profileDatasetId",
  "profileDatasetItemCount",
  "profileMatchedCount",
  "profileSampleKeys",
  "companyActorRunId",
  "companyDatasetId",
  "companyDatasetItemCount",
  "companyMatchedCount",
  "companySampleKeys",
  "externalFieldsApplied",
  "localFieldsApplied",
  "nativeFieldsExtracted",
  "nativeExtractedPaths",
  "externalRequestsAvoided",
  "cacheFieldsReused",
  "fieldsPopulated",
  "fieldsPreserved",
  "remainingMissing",
  "enrichmentDurationMs",
]);

const stripUnsafe = (value, depth = 0) => {
  if (value == null || depth > 4) return value;
  if (typeof value !== "object") {
    if (typeof value === "string" && value.length > 120) {
      return `${value.slice(0, 40)}…`;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((v) => stripUnsafe(v, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (/token|secret|api[_-]?key|password|cookie|authorization|email|phone|headline|content|payload/i.test(k)) {
      out[k] = "[redacted]";
      continue;
    }
    if (SAFE_KEYS.has(k) || depth === 0) {
      out[k] = stripUnsafe(v, depth + 1);
    }
  }
  return out;
};

const logEnrichment = (event, payload = {}) => {
  const name = String(event || "").startsWith("enrichment_")
    ? String(event)
    : `enrichment_${event}`;
  try {
    console.log(
      JSON.stringify({
        event: name,
        at: new Date().toISOString(),
        ...stripUnsafe(payload),
      })
    );
  } catch {
    console.log(JSON.stringify({ event: name, at: new Date().toISOString() }));
  }
};

module.exports = {
  logEnrichment,
  stripUnsafe,
};
