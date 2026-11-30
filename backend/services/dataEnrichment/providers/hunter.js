/**
 * Hunter.io email finder + verifier (M13.2).
 * Endpoints (verified docs):
 *   GET https://api.hunter.io/v2/email-finder
 *   GET https://api.hunter.io/v2/email-verifier
 *   GET https://api.hunter.io/v2/account
 * Auth: api_key query param or X-API-KEY header.
 */

const AppError = require("../../../utils/AppError");
const {
  getCachedDurable,
  setCachedDurable,
} = require("../durableCache");
const { asString } = require("../identity");

const HUNTER_BASE = "https://api.hunter.io/v2";

const extractApiKey = (credential) => {
  const secret = credential?.secret || credential || {};
  return String(
    secret.apiKey || secret.api_key || secret.token || secret.accessToken || ""
  ).trim();
};

const splitName = (fullName) => {
  const text = asString(fullName) || "";
  const parts = text.split(/\s+/).filter(Boolean);
  if (!parts.length) return { first_name: null, last_name: null };
  if (parts.length === 1) return { first_name: parts[0], last_name: null };
  return {
    first_name: parts[0],
    last_name: parts.slice(1).join(" "),
  };
};

const hunterRequest = async ({
  path,
  apiKey,
  query = {},
  fetchImpl,
}) => {
  const fetchFn = fetchImpl || fetch;
  const url = new URL(`${HUNTER_BASE}${path}`);
  url.searchParams.set("api_key", apiKey);
  for (const [k, v] of Object.entries(query)) {
    if (v == null || v === "") continue;
    url.searchParams.set(k, String(v));
  }
  const res = await fetchFn(url.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-API-KEY": apiKey,
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (res.status === 401 || res.status === 403) {
    throw new AppError(
      "Hunter API key is invalid or unauthorized.",
      400,
      "DATA_ENRICHMENT_HUNTER_UNAUTHORIZED"
    );
  }
  if (res.status === 429) {
    throw new AppError(
      "Hunter rate limit exceeded.",
      429,
      "DATA_ENRICHMENT_HUNTER_RATE_LIMIT"
    );
  }
  if (!res.ok) {
    const msg =
      json?.errors?.[0]?.details ||
      json?.errors?.[0]?.id ||
      json?.message ||
      `Hunter request failed (${res.status}).`;
    throw new AppError(msg, res.status >= 500 ? 502 : 400, "DATA_ENRICHMENT_HUNTER_ERROR");
  }
  return json;
};

const mapFinderResult = (data) => {
  const email = asString(data?.email);
  if (!email) return { patch: {}, fieldMeta: {}, status: "unmatched" };
  const verification = data?.verification || {};
  const status = asString(verification.status) || "unknown";
  // Never treat guessed pattern as confirmed without result email from Hunter.
  const patch = { "contact.workEmail": email };
  const fieldMeta = {
    "contact.workEmail": {
      provider: "hunter",
      sourceReference: "hunter:email-finder",
      retrievedAt: new Date().toISOString(),
      matchConfidence: asString(data.score) ? String(data.score) : "medium",
      verificationStatus: status,
      valueKind: "confirmed",
      hunterVerification: {
        status,
        date: verification.date || null,
      },
      sources: Array.isArray(data.sources) ? data.sources.slice(0, 5) : undefined,
    },
  };
  return { patch, fieldMeta, status: "matched", verificationStatus: status };
};

const enrichHunter = async ({
  identity,
  missingFields,
  credential,
  workspaceId,
  cacheTtlMs,
  allowLive = false,
  fetchImpl = null,
  fixtureFinder = null,
  fixtureVerifier = null,
  operation = "find_work_email",
} = {}) => {
  const missing = new Set(missingFields || []);
  const apiKey = extractApiKey(credential);
  const wantEmail = missing.has("contact.workEmail") || operation === "find_work_email";
  const wantVerify =
    operation === "verify_work_email" ||
    (wantEmail && identity.workEmail);

  let patch = {};
  let fieldMeta = {};
  let lookups = 0;
  const statuses = [];

  if (operation === "verify_work_email") {
    const email = asString(identity.workEmail);
    if (!email) {
      return {
        patch: {},
        fieldMeta: {},
        lookups: 0,
        provider: "hunter",
        statuses: [{ kind: "email", status: "unresolved", reason: "work_email_required" }],
      };
    }
    const keyParts = {
      workspaceId,
      provider: "hunter",
      kind: "verify",
      identityKey: email.toLowerCase(),
      fieldsKey: "email",
    };
    let result = await getCachedDurable(keyParts);
    if (!result && fixtureVerifier) {
      result = fixtureVerifier;
      await setCachedDurable(keyParts, result, cacheTtlMs);
    } else if (!result && allowLive) {
      if (!apiKey) {
        throw new AppError(
          "Connect a Hunter API key credential.",
          400,
          "DATA_ENRICHMENT_HUNTER_CREDENTIAL_REQUIRED"
        );
      }
      lookups += 1;
      const json = await hunterRequest({
        path: "/email-verifier",
        apiKey,
        query: { email },
        fetchImpl,
      });
      result = json?.data || json;
      await setCachedDurable(keyParts, result, cacheTtlMs);
    } else if (!result && !allowLive) {
      statuses.push({ kind: "email", status: "skipped", reason: "live_hunter_disabled" });
    }
    if (result) {
      const status = asString(result.status) || "unknown";
      // Preserve existing email; attach verification metadata only.
      if (wantEmail || identity.workEmail) {
        patch["contact.workEmail"] = email;
        fieldMeta["contact.workEmail"] = {
          provider: "hunter",
          sourceReference: "hunter:email-verifier",
          retrievedAt: new Date().toISOString(),
          matchConfidence: "high",
          verificationStatus: status,
          valueKind: "confirmed",
          hunterVerification: {
            status,
            result: asString(result.result),
            score: result.score ?? null,
          },
        };
      }
      statuses.push({ kind: "email", status: "verified_lookup", verificationStatus: status });
    }
    return { patch, fieldMeta, lookups, provider: "hunter", statuses };
  }

  if (!wantEmail) {
    return { patch: {}, fieldMeta: {}, lookups: 0, provider: "hunter", statuses: [] };
  }

  const domain = identity.domain;
  const { first_name, last_name } = splitName(identity.fullName);
  if (!domain || !first_name) {
    return {
      patch: {},
      fieldMeta: {},
      lookups: 0,
      provider: "hunter",
      statuses: [
        {
          kind: "email",
          status: "unresolved",
          reason: "domain_and_name_required",
        },
      ],
    };
  }

  const keyParts = {
    workspaceId,
    provider: "hunter",
    kind: "finder",
    identityKey: `${domain}|${first_name}|${last_name || ""}`.toLowerCase(),
    fieldsKey: "workEmail",
  };
  let result = await getCachedDurable(keyParts);
  if (!result && fixtureFinder) {
    result = fixtureFinder;
    await setCachedDurable(keyParts, result, cacheTtlMs);
  } else if (!result && allowLive) {
    if (!apiKey) {
      throw new AppError(
        "Connect a Hunter API key credential.",
        400,
        "DATA_ENRICHMENT_HUNTER_CREDENTIAL_REQUIRED"
      );
    }
    lookups += 1;
    const json = await hunterRequest({
      path: "/email-finder",
      apiKey,
      query: {
        domain,
        first_name,
        last_name: last_name || undefined,
        company: identity.companyName || undefined,
      },
      fetchImpl,
    });
    result = json?.data || json;
    await setCachedDurable(keyParts, result, cacheTtlMs);
  } else if (!result && !allowLive) {
    statuses.push({ kind: "email", status: "skipped", reason: "live_hunter_disabled" });
  }

  if (result) {
    const mapped = mapFinderResult(result);
    patch = mapped.patch;
    fieldMeta = mapped.fieldMeta;
    statuses.push({
      kind: "email",
      status: mapped.status,
      verificationStatus: mapped.verificationStatus,
    });
  } else if (!statuses.length) {
    statuses.push({ kind: "email", status: "unmatched" });
  }

  return { patch, fieldMeta, lookups, provider: "hunter", statuses };
};

const testHunterConnection = async ({ credential, fetchImpl }) => {
  const apiKey = extractApiKey(credential);
  if (!apiKey) {
    return {
      ok: false,
      code: "DATA_ENRICHMENT_HUNTER_CREDENTIAL_REQUIRED",
      message: "API key required.",
    };
  }
  try {
    const json = await hunterRequest({
      path: "/account",
      apiKey,
      fetchImpl,
    });
    const requests = json?.data?.requests || json?.requests || null;
    return {
      ok: true,
      provider: "hunter",
      usage: requests
        ? {
            available: true,
            searches: requests.searches || null,
            verifications: requests.verifications || null,
          }
        : { available: false, reason: "Usage details unavailable." },
    };
  } catch (err) {
    return {
      ok: false,
      code: err.code || "DATA_ENRICHMENT_HUNTER_ERROR",
      message: err.message || "Hunter connection failed.",
    };
  }
};

module.exports = {
  enrichHunter,
  mapFinderResult,
  extractApiKey,
  testHunterConnection,
  capability: {
    implemented: true,
    findWorkEmail: true,
    verifyWorkEmail: true,
  },
};
