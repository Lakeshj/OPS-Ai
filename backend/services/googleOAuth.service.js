/**
 * Part 14D.5 — Google OAuth on existing workflow_credentials (secretBox).
 * Tokens never enter workflow JSON, node parameters, runs, Copilot, or export.
 */

const crypto = require("crypto");
const { v4: uuidv4 } = require("uuid");
const config = require("../config");
const AppError = require("../utils/AppError");
const { pool } = require("../config/database");
const { encryptSecret, decryptSecret } = require("./secretBox.service");
const { assertWorkspaceAccess } = require("./authorization.service");
const {
  allocateUniqueCredentialName,
} = require("./credentialName.util");

const GOOGLE_PRODUCTS = Object.freeze({
  google_gsc: {
    type: "google_gsc",
    label: "Google Search Console",
    scopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
  },
  google_ga4: {
    type: "google_ga4",
    label: "Google Analytics",
    scopes: ["https://www.googleapis.com/auth/analytics.readonly"],
  },
  google_gmail: {
    type: "google_gmail",
    label: "Gmail",
    scopes: [
      "https://www.googleapis.com/auth/gmail.modify",
      "https://www.googleapis.com/auth/gmail.send",
      "https://www.googleapis.com/auth/gmail.compose",
    ],
  },
  google_sheets: {
    type: "google_sheets",
    label: "Google Sheets",
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  },
  google_ads: {
    type: "google_ads",
    label: "Google Ads",
    scopes: ["https://www.googleapis.com/auth/adwords"],
  },
});

/** Author-facing Gmail permission toggles (maps to OAuth scopes). */
const GMAIL_PERMISSION_OPTIONS = Object.freeze([
  {
    id: "modify",
    label: "Read and manage mail",
    description: "List, read, label, and delete messages (required for most Gmail steps)",
    scope: "https://www.googleapis.com/auth/gmail.modify",
    defaultEnabled: true,
  },
  {
    id: "send",
    label: "Send email",
    description: "Send messages on your behalf",
    scope: "https://www.googleapis.com/auth/gmail.send",
    defaultEnabled: true,
  },
  {
    id: "compose",
    label: "Create drafts",
    description: "Create and update drafts",
    scope: "https://www.googleapis.com/auth/gmail.compose",
    defaultEnabled: true,
  },
]);

const GMAIL_SCOPE_BY_ID = Object.freeze(
  Object.fromEntries(GMAIL_PERMISSION_OPTIONS.map((p) => [p.id, p.scope]))
);

const GOOGLE_TYPES = new Set(Object.keys(GOOGLE_PRODUCTS));

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DEFAULT_TIMEOUT_MS = 25000;
const REFRESH_SKEW_MS = 60_000;

/** Explicit OAuth application modes (14D.5.4B). Do not infer ambiguously. */
const OAUTH_APP_MODE = Object.freeze({
  CUSTOM_APP: "CUSTOM_APP",
  PLATFORM_MANAGED: "PLATFORM_MANAGED",
});

const hooks = {
  transport: null,
  now: () => Date.now(),
  credentialResolver: null,
  credentialSaver: null,
  logger: (fields) => {
    try {
      console.info("[google-oauth]", JSON.stringify(redactLog(fields)));
    } catch {
      // ignore
    }
  },
};

/** Bounded one-time nonces from signed OAuth state (TTL = state exp). */
const consumedNonces = new Map();
const MAX_CONSUMED_NONCES = 4000;

const withGoogleOAuthTestHooks = async (overrides, fn) => {
  const prev = { ...hooks };
  Object.assign(hooks, overrides || {});
  try {
    return await fn();
  } finally {
    Object.assign(hooks, prev);
  }
};

const pruneConsumedNonces = (now) => {
  for (const [nonce, exp] of consumedNonces) {
    if (Number(exp) < now) consumedNonces.delete(nonce);
  }
  while (consumedNonces.size > MAX_CONSUMED_NONCES) {
    const first = consumedNonces.keys().next().value;
    if (first == null) break;
    consumedNonces.delete(first);
  }
};

const resetOauthNonceStore = () => consumedNonces.clear();

/** Short-lived connection attempts for parent-window polling when postMessage/COOP fail. */
const oauthAttempts = new Map();
const OAUTH_ATTEMPT_TTL_MS = 10 * 60 * 1000;
const MAX_OAUTH_ATTEMPTS = 2000;

const pruneOauthAttempts = (now) => {
  for (const [id, row] of oauthAttempts) {
    if (Number(row?.exp) < now) oauthAttempts.delete(id);
  }
  while (oauthAttempts.size > MAX_OAUTH_ATTEMPTS) {
    const first = oauthAttempts.keys().next().value;
    if (first == null) break;
    oauthAttempts.delete(first);
  }
};

const createOauthAttempt = ({
  workspaceId,
  userId,
  product,
  credentialId,
}) => {
  const now = hooks.now();
  pruneOauthAttempts(now);
  const id = uuidv4();
  oauthAttempts.set(id, {
    id,
    workspaceId: String(workspaceId || ""),
    userId: String(userId || ""),
    product: String(product || ""),
    credentialId: credentialId || null,
    status: "pending",
    stage: "oauth_start",
    error: null,
    createdAt: now,
    exp: now + OAUTH_ATTEMPT_TTL_MS,
  });
  return id;
};

const patchOauthAttempt = (attemptId, patch = {}) => {
  const id = String(attemptId || "").trim();
  if (!id) return null;
  const row = oauthAttempts.get(id);
  if (!row) return null;
  const next = { ...row, ...patch };
  oauthAttempts.set(id, next);
  return next;
};

const getGoogleOAuthAttemptStatus = ({ attemptId, workspaceId, userId }) => {
  const id = String(attemptId || "").trim();
  const ws = String(workspaceId || "").trim();
  const uid = String(userId || "").trim();
  if (!id || !ws || !uid) {
    throw new AppError("OAuth attempt is required", 400, "VALIDATION_ERROR");
  }
  pruneOauthAttempts(hooks.now());
  const row = oauthAttempts.get(id);
  if (!row) {
    return { status: "unknown", attemptId: id, product: null, credentialId: null };
  }
  if (row.workspaceId !== ws || row.userId !== uid) {
    throw new AppError("OAuth attempt not found", 404, "NOT_FOUND");
  }
  return {
    status: row.status,
    attemptId: row.id,
    product: row.product,
    credentialId: row.credentialId || null,
    error: row.error || null,
    stage: row.stage || null,
  };
};

const resetOauthAttemptStore = () => oauthAttempts.clear();

/** Mark signed-state nonce used. Replay of the same callback state is rejected. */
const consumeOauthNonce = (parsed) => {
  const nonce = String(parsed?.nonce || "");
  if (!/^[a-f0-9]{16}$/.test(nonce)) {
    throw new AppError("Invalid OAuth state", 400, "GOOGLE_OAUTH_STATE");
  }
  const now = hooks.now();
  pruneConsumedNonces(now);
  if (consumedNonces.has(nonce)) {
    throw new AppError(
      "OAuth state already used — start connect again",
      400,
      "GOOGLE_OAUTH_STATE"
    );
  }
  consumedNonces.set(nonce, Number(parsed.exp) || now + 10 * 60 * 1000);
};

const stateSecret = () =>
  String(config.workflows.credentialsKey || config.jwt.secret || "dev");

const signState = (payload) => {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", stateSecret())
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
};

const verifyState = (state) => {
  const raw = String(state || "");
  const dot = raw.lastIndexOf(".");
  if (dot < 8) {
    throw new AppError("Invalid OAuth state", 400, "GOOGLE_OAUTH_STATE");
  }
  const body = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = crypto
    .createHmac("sha256", stateSecret())
    .update(body)
    .digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AppError("Invalid OAuth state", 400, "GOOGLE_OAUTH_STATE");
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new AppError("Invalid OAuth state", 400, "GOOGLE_OAUTH_STATE");
  }
  if (parsed.flow && parsed.flow !== "google") {
    throw new AppError("Invalid OAuth state", 400, "GOOGLE_OAUTH_STATE");
  }
  if (!parsed || parsed.exp < hooks.now()) {
    throw new AppError("OAuth state expired — start connect again", 400, "GOOGLE_OAUTH_STATE");
  }
  return parsed;
};

const redactLog = (fields = {}) => {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (/authorization|access[_-]?token|refresh[_-]?token|client[_-]?secret|developer[_-]?token/i.test(k)) {
      out[k] = "[REDACTED]";
      continue;
    }
    if (k === "headers" && v && typeof v === "object") {
      const h = {};
      for (const [hk, hv] of Object.entries(v)) {
        h[hk] = /authorization|token|secret/i.test(hk) ? "[REDACTED]" : hv;
      }
      out[k] = h;
      continue;
    }
    out[k] = v;
  }
  return out;
};

const clientConfig = () => ({
  clientId: String(config.googleOAuth?.clientId || process.env.GOOGLE_OAUTH_CLIENT_ID || "").trim(),
  clientSecret: String(
    config.googleOAuth?.clientSecret || process.env.GOOGLE_OAUTH_CLIENT_SECRET || ""
  ).trim(),
  redirectUri: String(
    config.googleOAuth?.redirectUri ||
      process.env.GOOGLE_OAUTH_REDIRECT_URI ||
      "http://localhost:5013/api/google-oauth/callback"
  ).trim(),
});

const redirectUri = () => clientConfig().redirectUri;

const platformClientConfigured = () => {
  const cfg = clientConfig();
  return Boolean(cfg.clientId && cfg.clientSecret);
};

/**
 * Resolve which OAuth application credentials to use for authorize/refresh.
 * CUSTOM_APP: per-credential Client ID (config) + Client Secret (secret).
 * PLATFORM_MANAGED: optional server GOOGLE_OAUTH_* (legacy / convenience).
 */
const resolveOAuthApp = (secret = {}, cfg = {}) => {
  const modeRaw = String(
    cfg.oauthAppMode || secret.oauthAppMode || ""
  ).trim();
  const hasCustom =
    Boolean(String(cfg.clientId || secret.clientId || "").trim()) &&
    Boolean(String(secret.clientSecret || "").trim());

  let mode = modeRaw;
  if (!mode) {
    // Legacy rows: tokens only → PLATFORM_MANAGED; new rows with client → CUSTOM_APP
    mode = hasCustom
      ? OAUTH_APP_MODE.CUSTOM_APP
      : OAUTH_APP_MODE.PLATFORM_MANAGED;
  }

  if (mode === OAUTH_APP_MODE.CUSTOM_APP) {
    const clientId = String(cfg.clientId || secret.clientId || "").trim();
    const clientSecret = String(secret.clientSecret || "").trim();
    if (!clientId || !clientSecret) {
      throw new AppError(
        "Add Client ID and Client Secret on this Google connection before connecting.",
        400,
        "GOOGLE_OAUTH_APP_REQUIRED"
      );
    }
    return {
      mode: OAUTH_APP_MODE.CUSTOM_APP,
      clientId,
      clientSecret,
      redirectUri: redirectUri(),
    };
  }

  if (mode !== OAUTH_APP_MODE.PLATFORM_MANAGED) {
    throw new AppError(
      "Unknown Google OAuth app mode for this connection",
      400,
      "VALIDATION_ERROR"
    );
  }

  const platform = clientConfig();
  if (!platform.clientId || !platform.clientSecret) {
    if (hooks.transport) {
      return {
        mode: OAUTH_APP_MODE.PLATFORM_MANAGED,
        clientId: "test-client",
        clientSecret: "test-secret",
        redirectUri: platform.redirectUri,
      };
    }
    throw new AppError(
      "Gmail sign-in is not available on this OpsAi instance yet. Please contact your workspace administrator.",
      503,
      "GOOGLE_OAUTH_NOT_CONFIGURED"
    );
  }
  return {
    mode: OAUTH_APP_MODE.PLATFORM_MANAGED,
    clientId: platform.clientId,
    clientSecret: platform.clientSecret,
    redirectUri: platform.redirectUri,
  };
};

/** @deprecated Prefer resolveOAuthApp — kept for PLATFORM_MANAGED-only callers. */
const requireClientConfig = () => {
  const resolved = resolveOAuthApp({}, { oauthAppMode: OAUTH_APP_MODE.PLATFORM_MANAGED });
  return {
    clientId: resolved.clientId,
    clientSecret: resolved.clientSecret,
    redirectUri: resolved.redirectUri,
  };
};

/** REST prefix for the current Ads API. v25.2 is served on /v25/. */
const GOOGLE_ADS_API_VERSION = "v25";

const collectAdsErrorPairs = (errors, pairs) => {
  if (!Array.isArray(errors)) return;
  for (const entry of errors) {
    const errorCode = entry?.errorCode;
    if (errorCode && typeof errorCode === "object") {
      for (const [group, value] of Object.entries(errorCode)) {
        pairs.push({ type: String(group || ""), code: String(value || "") });
      }
    }
  }
};

const adsFailureDetails = (body) => {
  const root = body && typeof body === "object" ? body : {};
  const error = root.error && typeof root.error === "object" ? root.error : root;
  const pairs = [];
  let requestId = "";
  const visit = (detail) => {
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) return;
    if (!requestId && detail.requestId) requestId = String(detail.requestId);
    collectAdsErrorPairs(detail.errors, pairs);
    if (detail.googleAdsFailure) visit(detail.googleAdsFailure);
    if (Array.isArray(detail.details)) detail.details.forEach(visit);
  };
  visit(error);
  if (Array.isArray(root.details)) root.details.forEach(visit);
  return {
    pairs,
    requestId,
    grpcStatus: String(error.status || ""),
    reason: String(error.reason || ""),
  };
};

const presentGoogleAdsPermissionError = ({ customerId, loginCustomerId } = {}) => {
  const login = safeAdsId(loginCustomerId);
  const customer = safeAdsId(customerId);
  if (login) {
    return {
      title: "Google Ads access denied",
      message: [
        "The selected Login Customer ID does not appear to have access to this Google Ads account.",
        "If you access the customer account directly, leave Login Customer ID blank and try again.",
        "If you use a manager account, verify that the selected manager account manages this customer and that your Google user has access to it.",
      ].join("\n\n"),
    };
  }
  return {
    title: "Google Ads access denied",
    message: customer
      ? `The connected Google account does not have permission to access customer ${customer}.\n\nVerify that this Google user has access to the selected Google Ads account.`
      : "The connected Google account does not have permission to access the selected Google Ads account.\n\nVerify that this Google user has access to the selected Google Ads account.",
  };
};

const safeAdsId = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  return /^\d{10}$/.test(digits) ? digits : "";
};

const safeRequestId = (value) => {
  const text = String(value || "").trim();
  return /^[A-Za-z0-9_.:-]{1,80}$/.test(text) ? text : "";
};

const adsResponseMeta = ({ url, requestHeaders = {}, responseHeaders = {}, body }) => {
  const parsed = adsFailureDetails(body && typeof body === "object" ? body : {});
  const versionMatch = String(url || "").match(/googleads\.googleapis\.com\/(v\d+(?:\.\d+)?)\//i);
  const customerMatch = String(url || "").match(/\/customers\/(\d{10})\//);
  const headerRequestId =
    responseHeaders?.["request-id"] || responseHeaders?.["x-request-id"] || "";
  return {
    apiVersion: versionMatch ? versionMatch[1] : "",
    customerId: customerMatch ? customerMatch[1] : "",
    loginCustomerId: safeAdsId(requestHeaders["login-customer-id"]),
    developerHeaderSent: Boolean(String(requestHeaders["developer-token"] || "").trim()),
    requestId: safeRequestId(headerRequestId || parsed.requestId),
    errorType: parsed.pairs[0]?.type || "",
    googleCode: parsed.pairs[0]?.code || "",
  };
};

const describeGoogleAdsError = (status, body, options = {}) => {
  const parsed = adsFailureDetails(body && typeof body === "object" ? body : {});
  const codes = parsed.pairs.map((pair) => `${pair.type}:${pair.code}`);
  const enumBlob = `${codes.join(" ")} ${parsed.grpcStatus} ${parsed.reason}`;
  const googleCode = parsed.pairs[0]?.code || "";
  const errorType = parsed.pairs[0]?.type || "";
  const htmlBody = typeof body === "string" && /<html/i.test(body);
  const customerId = safeAdsId(options.customerId);
  const loginCustomerId = safeAdsId(options.loginCustomerId);
  let code = "GOOGLE_ADS_API_ERROR";
  let title = "Google Ads request failed";
  let summary = "Google Ads API rejected the report request.";
  let retryable = false;
  if (googleCode === "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" || /CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION/.test(enumBlob)) {
    title = "Google Ads project not approved";
    summary = "Google Ads API project is not approved for production accounts.";
  } else if (status === 429 || /RESOURCE_EXHAUSTED|quotaError/i.test(enumBlob)) {
    code = "GOOGLE_ADS_QUOTA";
    title = "Google Ads quota exceeded";
    summary = "Google Ads API quota exceeded. Try again later.";
    retryable = true;
  } else if (/DEVELOPER_TOKEN|developerTokenError/i.test(enumBlob)) {
    code = "GOOGLE_ADS_DEVELOPER_TOKEN";
    title = "Google Ads developer token rejected";
    summary = "Google Ads developer token was rejected. Update it on the Google Ads credential.";
  } else if (status === 401 || /AUTHENTICATION|UNAUTHENTICATED/i.test(enumBlob)) {
    code = "GOOGLE_UNAUTHORIZED";
    title = "Google Ads credential expired";
    summary = "Google Ads credential expired or was revoked. Reconnect it.";
  } else if (/CUSTOMER_NOT_ENABLED/.test(enumBlob)) {
    code = "CUSTOMER_NOT_ENABLED";
    title = "Google Ads customer not enabled";
    summary = "That Google Ads customer is not enabled.";
  } else if (/USER_PERMISSION_DENIED|NOT_ADS_USER|CUSTOMER_NOT_FOUND/.test(enumBlob)) {
    const copy = presentGoogleAdsPermissionError({ customerId, loginCustomerId });
    code = "USER_PERMISSION_DENIED";
    title = copy.title;
    summary = copy.message;
  } else if (status === 400 || /QUERY_ERROR|queryError|BAD_ENUM|UNRECOGNIZED_FIELD|REQUEST_ERROR|requestError/i.test(enumBlob)) {
    code = "GOOGLE_ADS_QUERY";
    title = "Google Ads query rejected";
    summary = "Google Ads rejected the report configuration.";
  } else if (status === 403 || /PERMISSION_DENIED/i.test(parsed.grpcStatus)) {
    const copy = presentGoogleAdsPermissionError({ customerId, loginCustomerId });
    code = "USER_PERMISSION_DENIED";
    title = copy.title;
    summary = copy.message;
  } else if (status === 404 || htmlBody) {
    title = "Google Ads API not found";
    summary = "Google Ads API version was not found.";
  } else if (status >= 500) {
    code = "GOOGLE_ADS_UNAVAILABLE";
    title = "Google Ads temporarily unavailable";
    summary = "Google Ads API is temporarily unavailable.";
    retryable = true;
  }
  const shownCode =
    googleCode ||
    (code === "USER_PERMISSION_DENIED"
      ? "USER_PERMISSION_DENIED"
      : status === 404 || htmlBody
        ? "NOT_FOUND"
        : parsed.grpcStatus || "UNKNOWN");
  const requestId = safeRequestId(options.requestId || parsed.requestId);
  const details = {
    httpStatus: Number(status) || 0,
    errorCode: shownCode,
    googleCode: googleCode || shownCode,
    errorType: errorType || null,
    googleStatus: parsed.grpcStatus || null,
    requestId: requestId || null,
    apiVersion: options.apiVersion || null,
    customerId: customerId || null,
    loginCustomerId: loginCustomerId || null,
    reportType: options.reportType ? String(options.reportType) : null,
  };
  const err = new Error(summary);
  err.code = code;
  err.title = title;
  err.provider = "google_ads";
  err.statusCode = status === 401 ? 400 : status >= 400 && status < 600 ? status : 502;
  err.providerStatus = status;
  err.retryable = retryable;
  err.details = details;
  err.googleAds = {
    ...details,
    code: shownCode,
    developerHeaderSent:
      options.developerHeaderSent == null ? null : Boolean(options.developerHeaderSent),
  };
  return err;
};

const annotateGoogleAdsError = (err, context = {}) => {
  if (!err || typeof err !== "object") return err;
  const googleAds = err.googleAds && typeof err.googleAds === "object" ? { ...err.googleAds } : {};
  const details = err.details && typeof err.details === "object" ? { ...err.details } : { ...googleAds };
  if (context.reportType) {
    details.reportType = String(context.reportType);
    googleAds.reportType = String(context.reportType);
  }
  if (context.apiVersion) {
    details.apiVersion = String(context.apiVersion);
    googleAds.apiVersion = String(context.apiVersion);
  }
  if (safeAdsId(context.customerId)) {
    details.customerId = safeAdsId(context.customerId);
    googleAds.customerId = details.customerId;
  }
  if (Object.prototype.hasOwnProperty.call(context, "loginCustomerId")) {
    details.loginCustomerId = safeAdsId(context.loginCustomerId) || null;
    googleAds.loginCustomerId = details.loginCustomerId;
  } else if (safeAdsId(context.loginCustomerId)) {
    details.loginCustomerId = safeAdsId(context.loginCustomerId);
    googleAds.loginCustomerId = details.loginCustomerId;
  }
  err.googleAds = googleAds;
  err.details = details;
  if (
    err.code === "USER_PERMISSION_DENIED" ||
    err.code === "GOOGLE_ADS_CUSTOMER_UNAUTHORIZED"
  ) {
    const copy = presentGoogleAdsPermissionError(details);
    err.code = "USER_PERMISSION_DENIED";
    err.title = copy.title;
    err.message = copy.message;
    err.provider = "google_ads";
  }
  return err;
};

const sanitizeGoogleError = (status, body, options = {}) => {
  const product = String(options.product || options.requiredType || "");
  if (product === "google_ads") {
    return describeGoogleAdsError(status, body, options);
  }
  const code =
    status === 401
      ? "GOOGLE_UNAUTHORIZED"
      : status === 403
        ? "GOOGLE_FORBIDDEN"
        : status === 404
          ? "GOOGLE_NOT_FOUND"
          : status === 429
            ? "GOOGLE_QUOTA"
            : status === 400
              ? "GOOGLE_BAD_REQUEST"
              : status >= 500
                ? "GOOGLE_UNAVAILABLE"
                : "GOOGLE_ERROR";
  const bodyText =
    typeof body === "string"
      ? body
      : body != null
        ? JSON.stringify(body)
        : "";
  const gmailApiDisabled =
    product === "google_gmail" &&
    /SERVICE_DISABLED|accessNotConfigured|Gmail API has not been used|API has not been used in project/i.test(
      bodyText
    );
  const gmailProjectNumber = String(
    config.googleOAuth?.clientId || process.env.GOOGLE_OAUTH_CLIENT_ID || ""
  )
    .split("-")[0]
    .replace(/\D/g, "");
  const gmailEnableUrl = gmailProjectNumber
    ? `https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=${gmailProjectNumber}`
    : "https://console.cloud.google.com/apis/library/gmail.googleapis.com";
  const forbiddenMessage = gmailApiDisabled
    ? `Gmail API is not enabled for Google Cloud project ${gmailProjectNumber || "this OAuth client"}. Open ${gmailEnableUrl}, click Enable, wait a minute, then connect Gmail again.`
    : product === "google_gmail"
      ? "Google denied Gmail access. Reconnect and enable the Gmail permissions you need (read/manage, send, drafts). If this keeps failing, enable Gmail API on the OpsAi Google Cloud project."
      : "Google denied access to this resource. Check property permissions.";
  const insufficientScope =
    /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(
      bodyText
    );
  const googleReason = (() => {
    try {
      const errors = body?.error?.errors;
      if (Array.isArray(errors) && errors[0]?.reason) return String(errors[0].reason);
      if (body?.error?.status) return String(body.error.status);
    } catch {
      /* ignore */
    }
    return null;
  })();
  const googleMessage = (() => {
    try {
      return String(body?.error?.message || "").trim() || null;
    } catch {
      return null;
    }
  })();

  let message =
    status === 401
      ? "Google credential expired or was revoked. Reconnect it in Credentials."
      : status === 403
        ? insufficientScope
          ? "This Google account is missing the Gmail permission required for this step. Reconnect and grant Gmail access."
          : forbiddenMessage
        : status === 404
          ? product === "google_gmail"
            ? "Gmail message or label was not found."
            : "Google resource was not found."
          : status === 429
            ? "Google API quota exceeded. Try again later."
            : status === 400
              ? product === "google_gmail"
                ? "Gmail rejected the request. Check the recipient, message id, or search filters."
                : "Google rejected the request. Check site URL, property ID, or parameters."
              : status >= 500
                ? "Google API is temporarily unavailable."
                : "Google API request failed.";

  // Sheets-specific actionable messages (keep GSC/GA4/Ads wording unchanged).
  if (product === "google_sheets") {
    const text = `${googleMessage || ""} ${bodyText}`;
    if (status === 401) {
      message =
        "Google Sheets credential expired or was revoked. Reconnect the Google Sheets account.";
    } else if (status === 403) {
      if (/protected|protect/i.test(text)) {
        message =
          "Google Sheets blocked the write because the destination is protected. Unprotect the range or use a writable tab.";
      } else if (insufficientScope) {
        message =
          "This Google account is missing spreadsheet edit permission. Reconnect Google Sheets with edit access.";
      } else {
        message =
          "Google Sheets denied access. Confirm the credential can edit this spreadsheet and tab.";
      }
    } else if (status === 404) {
      message =
        "Google Sheets spreadsheet or tab was not found. Check the spreadsheet ID and sheet name.";
    } else if (status === 400) {
      if (/exceeds grid limits|grid limits|above the max|beyond the last/i.test(text)) {
        message =
          "Google Sheets destination exceeds the sheet’s current grid capacity. OpsAi will expand the grid automatically when possible; if this persists, add rows/columns in Google Sheets and retry.";
      } else if (/Unable to parse range|invalid.*range|badRequest/i.test(text)) {
        message =
          "Google Sheets rejected the A1 range. Check the sheet name, starting column, and destination range.";
      } else if (/appendDimension|dimension/i.test(text)) {
        message =
          "Google Sheets could not expand the sheet grid. Check permissions and spreadsheet limits, then retry.";
      } else if (googleMessage) {
        message = `Google Sheets rejected the request: ${googleMessage}`;
      } else {
        message =
          "Google Sheets rejected the request. Check the spreadsheet, tab, range, and write permissions.";
      }
    }
  }

  const err = new Error(message);
  err.code = code;
  err.statusCode = status >= 400 && status < 600 ? status : 502;
  err.providerStatus = status;
  if (googleReason) err.googleReason = googleReason;
  if (googleMessage) err.googleMessage = googleMessage;
  if (status === 429) err.retryable = true;
  return err;
};

const defaultTransport = async (url, { method, headers, body, timeoutMs }) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: method || "GET",
      headers: headers || {},
      body: body == null ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      signal: controller.signal,
      redirect: "manual",
    });
    const contentType = res.headers.get("content-type") || "";
    const parsed = contentType.includes("application/json")
      ? await res.json().catch(() => null)
      : await res.text();
    return {
      status: res.status,
      ok: res.ok,
      body: parsed,
      headers: Object.fromEntries(res.headers.entries()),
    };
  } catch (err) {
    if (err && err.name === "AbortError") {
      const e = new Error(`Google request timed out after ${timeoutMs || DEFAULT_TIMEOUT_MS}ms`);
      e.code = "GOOGLE_TIMEOUT";
      throw e;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

const callTransport = (url, opts) => (hooks.transport || defaultTransport)(url, opts);

const encryptGoogleSecret = (secret) => encryptSecret(secret);
const decryptGoogleSecret = (payload) => decryptSecret(payload);

const loadCredential = async (credentialId, workspaceId) => {
  if (hooks.credentialResolver) {
    return hooks.credentialResolver(credentialId, workspaceId);
  }
  const [rows] = await pool.execute(
    `SELECT * FROM workflow_credentials WHERE id = ?`,
    [credentialId]
  );
  if (!rows.length) {
    throw new Error("Google credential not found — reconnect it in the node settings");
  }
  if (workspaceId && rows[0].workspace_id !== workspaceId) {
    const err = new Error("Credential belongs to a different workspace");
    err.code = "GOOGLE_WORKSPACE_DENIED";
    throw err;
  }
  let configObj = {};
  try {
    configObj = rows[0].config_json
      ? typeof rows[0].config_json === "object"
        ? rows[0].config_json
        : JSON.parse(rows[0].config_json)
      : {};
  } catch {
    configObj = {};
  }
  return {
    id: rows[0].id,
    type: rows[0].type,
    name: rows[0].name,
    workspaceId: rows[0].workspace_id,
    secret: decryptSecret(rows[0].secret_json),
    config: configObj && typeof configObj === "object" ? configObj : {},
  };
};

const saveCredentialSecret = async (credentialId, secret, configObj) => {
  if (hooks.credentialSaver) {
    return hooks.credentialSaver(credentialId, secret, configObj);
  }
  if (configObj !== undefined) {
    await pool.execute(
      `UPDATE workflow_credentials SET secret_json = ?, config_json = ? WHERE id = ?`,
      [encryptSecret(secret), JSON.stringify(configObj || {}), credentialId]
    );
    return;
  }
  await pool.execute(
    `UPDATE workflow_credentials SET secret_json = ? WHERE id = ?`,
    [encryptSecret(secret), credentialId]
  );
};

const isGoogleAuthFailure = (err) => {
  const code = String(err?.code || "");
  const status = Number(err?.statusCode || err?.status || 0);
  const msg = String(err?.message || "");
  if (code === "GOOGLE_OAUTH_CLIENT_REJECTED" || code === "GOOGLE_OAUTH_INCOMPLETE") {
    return false;
  }
  if (code === "GOOGLE_UNAUTHORIZED" || code === "MCP_CREDENTIAL_UNAUTHORIZED") {
    return true;
  }
  // Raw 401 from Google token endpoints after invalid_grant — not every 400/403.
  return status === 401 && /expired|revoked|invalid_grant|unauthor/i.test(msg);
};

/**
 * Persist reconnect-required on the SAME credential row after refresh/auth failure.
 * Does not create a new credential. Never logs tokens.
 */
const markGoogleCredentialReconnectRequired = async (
  credentialId,
  secret = {},
  configObj = {}
) => {
  if (!credentialId) return;
  const nextSecret = {
    ...(secret && typeof secret === "object" ? secret : {}),
    revoked: true,
  };
  const nextConfig = {
    ...(configObj && typeof configObj === "object" ? configObj : {}),
    connected: false,
    reconnectRequired: true,
  };
  try {
    await saveCredentialSecret(credentialId, nextSecret, nextConfig);
    hooks.logger({
      event: "google_credential_reconnect_required",
      credentialId: String(credentialId),
    });
  } catch (err) {
    hooks.logger({
      event: "google_credential_reconnect_mark_failed",
      credentialId: String(credentialId),
      code: err?.code || null,
    });
  }
};

const expiryMs = (secret) => {
  if (!secret) return 0;
  if (Number.isFinite(Number(secret.expiryMs))) return Number(secret.expiryMs);
  if (secret.expiry) {
    const n = Date.parse(secret.expiry);
    if (Number.isFinite(n)) return n;
  }
  if (Number.isFinite(Number(secret.expires_in))) {
    return hooks.now() + Number(secret.expires_in) * 1000;
  }
  return 0;
};

const refreshAccessToken = async (secret, cfg = {}) => {
  if (!secret?.refreshToken) {
    const err = new Error(
      "Google sign-in did not finish (no refresh token). Click Sign in with Google again."
    );
    err.code = "GOOGLE_OAUTH_INCOMPLETE";
    err.statusCode = 400;
    throw err;
  }
  const app = resolveOAuthApp(secret, cfg);
  hooks.logger({
    event: "google_token_refresh_started",
    oauthAppMode: app.mode,
    stage: "google_token_refresh_started",
  });
  const body = new URLSearchParams({
    client_id: app.clientId,
    client_secret: app.clientSecret,
    grant_type: "refresh_token",
    refresh_token: secret.refreshToken,
  }).toString();
  const res = await callTransport(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  });
  hooks.logger({
    event: "token_refresh",
    status: res.status,
    ok: res.ok,
    oauthAppMode: app.mode,
  });
  if (!res.ok) {
    const googleError =
      res.body && typeof res.body === "object"
        ? String(res.body.error || "")
        : "";
    const grantErr = /invalid_grant|revoked/i.test(
      `${googleError} ${
        res.body && typeof res.body === "object"
          ? res.body.error_description || ""
          : ""
      }`
    );
    hooks.logger({
      event: "google_token_refresh_failed",
      status: res.status,
      googleError: googleError || null,
      oauthAppMode: app.mode,
      stage: "google_token_refresh_failed",
    });
    if (googleError === "invalid_client") {
      throw new AppError(
        "Google rejected this connection's Client ID/Secret during token refresh. Update the Google Cloud OAuth client, then reconnect.",
        400,
        "GOOGLE_OAUTH_CLIENT_REJECTED"
      );
    }
    if (grantErr) {
      throw sanitizeGoogleError(401, null);
    }
    if (res.status >= 500) {
      throw sanitizeGoogleError(res.status, res.body);
    }
    throw sanitizeGoogleError(res.status, res.body);
  }
  const json = res.body && typeof res.body === "object" ? res.body : {};
  hooks.logger({
    event: "google_token_refresh_succeeded",
    oauthAppMode: app.mode,
    stage: "google_token_refresh_succeeded",
  });
  return {
    ...secret,
    accessToken: json.access_token,
    refreshToken: json.refresh_token || secret.refreshToken,
    tokenType: json.token_type || "Bearer",
    expiryMs: hooks.now() + Number(json.expires_in || 3600) * 1000,
    revoked: false,
    oauthAppMode: app.mode,
  };
};

const getValidAccessToken = async (secret, cfg = {}) => {
  if (secret?.revoked) {
    throw sanitizeGoogleError(401, null);
  }
  const exp = expiryMs(secret);
  if (!secret?.accessToken || exp - REFRESH_SKEW_MS <= hooks.now()) {
    return refreshAccessToken(secret, cfg);
  }
  return secret;
};

const googleAuthorizedFetch = async ({
  secret,
  config: credConfig = {},
  url,
  method = "GET",
  headers = {},
  body,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  credentialId = null,
  product = null,
}) => {
  let current = await getValidAccessToken(secret, credConfig);
  const send = async (tok) => {
    const hdrs = {
      Accept: "application/json",
      ...headers,
      Authorization: `Bearer ${tok.accessToken}`,
    };
    if (product === "google_ads") {
      const developerToken = String(
        tok?.developerToken || secret?.developerToken || ""
      ).trim();
      if (developerToken) hdrs["developer-token"] = developerToken;
    }
    if (body != null && !hdrs["Content-Type"] && !hdrs["content-type"]) {
      hdrs["Content-Type"] = "application/json";
    }
    const host = (() => {
      try {
        return new URL(url).host;
      } catch {
        return "invalid";
      }
    })();
    hooks.logger({
      event: "google_fetch",
      method,
      host,
      timeoutMs,
    });
    const response = await callTransport(url, {
      method,
      headers: hdrs,
      body:
        body == null || typeof body === "string" ? body : JSON.stringify(body),
      timeoutMs,
    });
    return { response, requestHeaders: hdrs };
  };

  let sent = await send(current);
  let res = sent.response;
  if (res.status === 401) {
    current = await refreshAccessToken(current, credConfig);
    if (credentialId) {
      await saveCredentialSecret(credentialId, current);
    }
    sent = await send(current);
    res = sent.response;
  } else if (credentialId && current !== secret) {
    await saveCredentialSecret(credentialId, current);
  }

  if (product === "google_ads") {
    const meta = adsResponseMeta({
      url,
      requestHeaders: sent.requestHeaders || {},
      responseHeaders: res.headers || {},
      body: res.body,
    });
    hooks.logger(
      redactLog({
        event: res.ok ? "google_ads_response" : "google_ads_error",
        httpStatus: res.status,
        googleCode: meta.googleCode || null,
        errorType: meta.errorType || null,
        requestId: meta.requestId || null,
        apiVersion: meta.apiVersion || null,
        customerId: meta.customerId || null,
        loginCustomerId: meta.loginCustomerId || null,
        developerHeaderSent: meta.developerHeaderSent,
      })
    );
    if (!res.ok) {
      throw describeGoogleAdsError(res.status, res.body, { product, ...meta });
    }
  } else if (!res.ok) {
    throw sanitizeGoogleError(res.status, res.body, { product });
  }
  return { ...res, secret: current };
};

const googleApiRequest = async ({
  credentialId,
  workspaceId,
  requiredType,
  url,
  method,
  headers,
  body,
  timeoutMs,
}) => {
  const cred = await loadCredential(credentialId, workspaceId);
  if (requiredType && cred.type !== requiredType) {
    const err = new Error(
      `This node needs a ${GOOGLE_PRODUCTS[requiredType]?.label || requiredType} credential`
    );
    err.code = "GOOGLE_CREDENTIAL_TYPE";
    throw err;
  }
  if (!GOOGLE_TYPES.has(cred.type)) {
    const err = new Error("Select a Google credential for this node");
    err.code = "GOOGLE_CREDENTIAL_REQUIRED";
    throw err;
  }
  try {
    const result = await googleAuthorizedFetch({
      secret: cred.secret,
      config: cred.config || {},
      url,
      method,
      headers,
      body,
      timeoutMs,
      credentialId: cred.id,
      product: requiredType || cred.type,
    });
    return result;
  } catch (err) {
    if (isGoogleAuthFailure(err)) {
      await markGoogleCredentialReconnectRequired(
        cred.id,
        cred.secret,
        cred.config || {}
      );
    }
    throw err;
  }
};

const normalizeSelectedGmailPermissions = (raw) => {
  const ids = Array.isArray(raw)
    ? raw.map((v) => String(v || "").trim()).filter(Boolean)
    : String(raw || "")
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
  const allowed = new Set(Object.keys(GMAIL_SCOPE_BY_ID));
  const picked = [...new Set(ids.filter((id) => allowed.has(id)))];
  if (picked.length) return picked;
  return GMAIL_PERMISSION_OPTIONS.filter((p) => p.defaultEnabled).map((p) => p.id);
};

const scopesFromGmailPermissions = (permissionIds) => {
  const ids = normalizeSelectedGmailPermissions(permissionIds);
  return ids.map((id) => GMAIL_SCOPE_BY_ID[id]).filter(Boolean);
};

const scopesForProduct = (product, cfg = {}, selectedScopes) => {
  // GSC/GA4/Sheets: request email so we can label multiple accounts.
  // Gmail already resolves email via users/me/profile — do not add identity
  // scopes here (keeps consent tighter for sensitive Gmail APIs).
  const withOptionalIdentity = (scopes) => {
    if (product === "google_gmail") return [...new Set(scopes.filter(Boolean))];
    return [
      ...new Set([
        ...scopes,
        "openid",
        "https://www.googleapis.com/auth/userinfo.email",
      ].filter(Boolean)),
    ];
  };

  if (Array.isArray(selectedScopes) && selectedScopes.length) {
    const cleaned = selectedScopes
      .map((s) => String(s || "").trim())
      .filter((s) => /^https:\/\/www\.googleapis\.com\/auth\//.test(s));
    if (cleaned.length) return withOptionalIdentity(cleaned);
  }
  if (product === "google_gmail") {
    if (Array.isArray(cfg.gmailPermissions) && cfg.gmailPermissions.length) {
      return withOptionalIdentity(
        scopesFromGmailPermissions(cfg.gmailPermissions)
      );
    }
  }
  const custom = String(cfg.customScopes || "").trim();
  if (custom) {
    return withOptionalIdentity(custom.split(/\s+/).filter(Boolean));
  }
  return withOptionalIdentity([...(GOOGLE_PRODUCTS[product]?.scopes || [])]);
};

const startGoogleOAuth = async (
  { workspaceId, workflowId, product, name, credentialId, gmailPermissions },
  authUser
) => {
  await assertWorkspaceAccess(authUser, workspaceId);
  if (!GOOGLE_PRODUCTS[product]) {
    throw new AppError("Unknown Google product", 400, "VALIDATION_ERROR");
  }

  const boundWorkflowId = String(workflowId || "").trim() || null;

  let app;
  let scopes;
  let credConfig = {};
  let credSecret = {};
  let displayName = String(name || GOOGLE_PRODUCTS[product].label).slice(0, 80);
  let permissionIds =
    product === "google_gmail"
      ? normalizeSelectedGmailPermissions(gmailPermissions)
      : [];

  if (credentialId) {
    const cred = await loadCredential(credentialId, workspaceId);
    if (cred.type !== product) {
      throw new AppError(
        "Credential type does not match this Google product",
        400,
        "VALIDATION_ERROR"
      );
    }
    credConfig = cred.config || {};
    credSecret = cred.secret || {};
    displayName = cred.name || displayName;
    app = resolveOAuthApp(credSecret, credConfig);
    if (product === "google_gmail" && !gmailPermissions) {
      permissionIds = normalizeSelectedGmailPermissions(
        credConfig.gmailPermissions
      );
    }
    scopes = scopesForProduct(
      product,
      {
        ...credConfig,
        ...(product === "google_gmail"
          ? { gmailPermissions: permissionIds }
          : {}),
      },
      undefined
    );
  } else {
    // Legacy: create-on-callback with PLATFORM_MANAGED only
    app = resolveOAuthApp(
      {},
      { oauthAppMode: OAUTH_APP_MODE.PLATFORM_MANAGED }
    );
    scopes = scopesForProduct(
      product,
      product === "google_gmail" ? { gmailPermissions: permissionIds } : {},
      undefined
    );
  }

  if (!scopes.length) {
    throw new AppError(
      "Select at least one Gmail permission before signing in.",
      400,
      "VALIDATION_ERROR"
    );
  }

  const actorUserId = String(authUser?.userId || authUser?.id || "").trim();
  if (!actorUserId) {
    throw new AppError("Not authenticated", 401, "UNAUTHORIZED");
  }

  const attemptId = createOauthAttempt({
    workspaceId,
    userId: actorUserId,
    product,
    credentialId: credentialId || null,
  });
  const state = signState({
    flow: "google",
    workspaceId,
    workflowId: boundWorkflowId,
    userId: actorUserId,
    product,
    name: displayName,
    credentialId: credentialId || null,
    oauthAppMode: app.mode,
    gmailPermissions: product === "google_gmail" ? permissionIds : undefined,
    requestedScopes: scopes,
    exp: hooks.now() + 10 * 60 * 1000,
    nonce: crypto.randomBytes(8).toString("hex"),
    attemptId,
  });
  const params = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    access_type: "offline",
    // Always force the Google account picker (no silent reuse of the last browser session).
    prompt: "select_account consent",
    include_granted_scopes: "false",
    state,
  });
  // Never bind a previous Google identity into the authorize URL.
  params.delete("login_hint");
  params.delete("authuser");

  // Direct OAuth URL. Wrapping this in AccountChooser?continue= truncates `state`
  // on both local and live, and the callback then fails with Invalid OAuth state.
  // prompt=select_account consent already opens the Google account picker.
  const url = `${AUTH_URL}?${params.toString()}`;

  let callbackOrigin = "";
  try {
    callbackOrigin = new URL(app.redirectUri).origin;
  } catch {
    callbackOrigin = "";
  }
  hooks.logger(
    redactLog({
      event: "oauth_start",
      product,
      oauthAppMode: app.mode,
      redirectHost: callbackOrigin || null,
      redirectIsLocalhost: /localhost|127\.0\.0\.1/i.test(app.redirectUri),
      scopeCount: scopes.length,
      hasCredentialId: Boolean(credentialId),
      attemptId,
      stage: "oauth_start",
    })
  );
  return {
    url,
    state,
    callbackOrigin,
    redirectUri: app.redirectUri,
    oauthAppMode: app.mode,
    scopes,
    attemptId,
    gmailPermissions: product === "google_gmail" ? permissionIds : undefined,
  };
};

const finishGoogleOAuth = async (code, state) => {
  const parsed = verifyState(state);
  consumeOauthNonce(parsed);
  const attemptId = String(parsed.attemptId || "").trim() || null;
  patchOauthAttempt(attemptId, { stage: "oauth_state_validated" });
  hooks.logger({
    event: "oauth_state_validated",
    product: parsed.product || null,
    attemptId,
    stage: "oauth_state_validated",
    hasCredentialId: Boolean(parsed.credentialId),
  });
  if (!GOOGLE_PRODUCTS[parsed.product]) {
    throw new AppError("Unknown Google product", 400, "VALIDATION_ERROR");
  }

  let existing = null;
  if (parsed.credentialId) {
    existing = await loadCredential(parsed.credentialId, parsed.workspaceId);
  }

  const app = existing
    ? resolveOAuthApp(existing.secret || {}, existing.config || {})
    : resolveOAuthApp(
        {},
        {
          oauthAppMode:
            parsed.oauthAppMode || OAUTH_APP_MODE.PLATFORM_MANAGED,
        }
      );

  const body = new URLSearchParams({
    client_id: app.clientId,
    client_secret: app.clientSecret,
    code: String(code || ""),
    grant_type: "authorization_code",
    redirect_uri: app.redirectUri,
  }).toString();
  patchOauthAttempt(attemptId, { stage: "oauth_exchange_started" });
  hooks.logger({
    event: "oauth_exchange_started",
    product: parsed.product || null,
    attemptId,
    oauthAppMode: app.mode,
    stage: "oauth_exchange_started",
  });
  const res = await callTransport(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  });
  hooks.logger({
    event: "oauth_code_exchange",
    status: res.status,
    ok: res.ok,
    oauthAppMode: app.mode,
    attemptId,
  });
  if (!res.ok) {
    const googleError =
      res.body && typeof res.body === "object" ? String(res.body.error || "") : "";
    hooks.logger({
      event: "oauth_exchange_failed",
      status: res.status,
      googleError: googleError || null,
      oauthAppMode: app.mode,
      product: parsed.product || null,
      attemptId,
      stage: "oauth_exchange_failed",
    });
    patchOauthAttempt(attemptId, {
      status: "failed",
      stage: "oauth_exchange_failed",
      error: "Google rejected the authorization code exchange.",
    });
    if (res.status === 401 || googleError === "invalid_client") {
      const productLabel =
        GOOGLE_PRODUCTS[parsed.product]?.label || "Google";
      throw new AppError(
        app.mode === OAUTH_APP_MODE.CUSTOM_APP
          ? `Google rejected the ${productLabel} Client ID/Secret. Use the secret from the same Google Cloud OAuth client as the Client ID, confirm the redirect URI is registered, then try Sign in with Google again.`
          : "Google rejected the platform login secret. Use the client secret from the same Google Cloud OAuth client as the client id, restart the backend, then connect again.",
        401,
        "GOOGLE_OAUTH_CLIENT_REJECTED"
      );
    }
    throw sanitizeGoogleError(res.status, res.body, { product: parsed.product });
  }
  hooks.logger({
    event: "oauth_exchange_succeeded",
    product: parsed.product || null,
    attemptId,
    oauthAppMode: app.mode,
    stage: "oauth_exchange_succeeded",
    hasAccessToken: Boolean(res.body && res.body.access_token),
    hasRefreshToken: Boolean(res.body && res.body.refresh_token),
  });
  patchOauthAttempt(attemptId, { stage: "oauth_exchange_succeeded" });
  const json = res.body && typeof res.body === "object" ? res.body : {};
  const requestedScopes = Array.isArray(parsed.requestedScopes)
    ? parsed.requestedScopes.map((s) => String(s || "").trim()).filter(Boolean)
    : scopesForProduct(
        parsed.product,
        {
          ...(existing?.config || {}),
          ...(parsed.product === "google_gmail"
            ? { gmailPermissions: parsed.gmailPermissions }
            : {}),
        },
        undefined
      );
  const grantedScopes = String(
    json.scope || requestedScopes.join(" ")
  )
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parsed.product === "google_gmail") {
    const missing = requestedScopes.filter((scope) => !grantedScopes.includes(scope));
    if (missing.length) {
      throw new AppError(
        "Google did not grant the selected Gmail permissions. On the consent screen, allow the Gmail access you selected, then try again.",
        400,
        "GOOGLE_OAUTH_SCOPES"
      );
    }
  }
  const mustReplaceRefresh =
    Boolean(existing?.secret?.revoked) ||
    Boolean(existing?.config?.reconnectRequired) ||
    !String(existing?.secret?.refreshToken || "").trim();
  if (mustReplaceRefresh && !String(json.refresh_token || "").trim()) {
    throw new AppError(
      "Google did not return a refresh token. Click Sign in with Google again and approve access (do not skip consent).",
      400,
      "GOOGLE_OAUTH_REFRESH_MISSING"
    );
  }
  const tokenSecret = {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || existing?.secret?.refreshToken || "",
    tokenType: json.token_type || "Bearer",
    expiryMs: hooks.now() + Number(json.expires_in || 3600) * 1000,
    scopes: grantedScopes.length
      ? grantedScopes
      : String(
          json.scope ||
            scopesForProduct(parsed.product, existing?.config || {}).join(" ")
        ).split(/\s+/),
    revoked: false,
    oauthAppMode: app.mode,
  };
  if (app.mode === OAUTH_APP_MODE.CUSTOM_APP && existing?.secret?.clientSecret) {
    tokenSecret.clientSecret = existing.secret.clientSecret;
  }
  if (existing?.secret?.developerToken) {
    tokenSecret.developerToken = existing.secret.developerToken;
  }
  if (!tokenSecret.accessToken) {
    throw new AppError("Google did not return an access token", 502, "GOOGLE_OAUTH_FAILED");
  }
  if (!tokenSecret.refreshToken) {
    throw new AppError(
      "Google did not return a refresh token. Click Sign in with Google again and approve access.",
      400,
      "GOOGLE_OAUTH_REFRESH_MISSING"
    );
  }

  let accountEmail = existing?.config?.accountEmail || "";
  if (tokenSecret.accessToken) {
    if (parsed.product === "google_gmail") {
      const profile = await callTransport(
        "https://gmail.googleapis.com/gmail/v1/users/me/profile",
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${tokenSecret.accessToken}`,
          },
          timeoutMs: 10000,
        }
      );
      if (!profile?.ok) {
        throw sanitizeGoogleError(profile?.status || 403, profile?.body, {
          product: "google_gmail",
        });
      }
      const email =
        profile?.body && typeof profile.body === "object"
          ? String(profile.body.emailAddress || "").trim()
          : "";
      if (email) accountEmail = email;
    } else if (!accountEmail) {
      try {
        const profile = await callTransport(
          "https://www.googleapis.com/oauth2/v2/userinfo",
          {
            method: "GET",
            headers: {
              Authorization: `Bearer ${tokenSecret.accessToken}`,
            },
            timeoutMs: 10000,
          }
        );
        if (profile?.ok && profile.body && typeof profile.body === "object") {
          const email = String(profile.body.email || "").trim();
          if (email) accountEmail = email;
        }
      } catch {
        // Labeling is best-effort for GSC/GA4/Sheets.
      }
    }
  }

  const gmailPermissions =
    parsed.product === "google_gmail"
      ? normalizeSelectedGmailPermissions(parsed.gmailPermissions)
      : undefined;
  const boundWorkflowId = String(parsed.workflowId || "").trim() || null;

  if (existing) {
    const nextConfig = {
      ...(existing.config || {}),
      oauthAppMode: app.mode,
      connected: true,
      reconnectRequired: false,
      ...(accountEmail ? { accountEmail } : {}),
      ...(gmailPermissions ? { gmailPermissions } : {}),
      ...(boundWorkflowId
        ? { workflowId: boundWorkflowId }
        : existing.config?.workflowId
          ? { workflowId: existing.config.workflowId }
          : {}),
    };
    if (app.mode === OAUTH_APP_MODE.CUSTOM_APP && existing.config?.clientId) {
      nextConfig.clientId = existing.config.clientId;
    }
    await saveCredentialSecret(existing.id, tokenSecret, nextConfig);
    if (accountEmail) {
      const nextName = await allocateUniqueCredentialName(
        parsed.workspaceId,
        `${GOOGLE_PRODUCTS[parsed.product].label} (${accountEmail})`,
        { excludeId: existing.id, type: existing.type || parsed.product }
      );
      try {
        await pool.execute(
          `UPDATE workflow_credentials SET name = ? WHERE id = ?`,
          [nextName, existing.id]
        );
      } catch {
        // Name refresh is best-effort.
      }
    }
    hooks.logger({
      event: "oauth_credential_persisted",
      product: parsed.product,
      attemptId,
      stage: "oauth_credential_persisted",
      updatedExisting: true,
    });
    patchOauthAttempt(attemptId, {
      status: "succeeded",
      credentialId: existing.id,
      stage: "oauth_attempt_completed",
      error: null,
    });
    hooks.logger({
      event: "oauth_attempt_completed",
      product: parsed.product,
      attemptId,
      stage: "oauth_attempt_completed",
      status: "succeeded",
    });
    return {
      credentialId: existing.id,
      workspaceId: parsed.workspaceId,
      product: parsed.product,
    };
  }

  const id = uuidv4();
  const createdBy = String(parsed.userId || "").trim();
  if (!createdBy) {
    throw new AppError(
      "Google connect failed — signed-in user missing from OAuth state. Try Sign in with Google again.",
      400,
      "GOOGLE_OAUTH_STATE"
    );
  }
  const displayName = await allocateUniqueCredentialName(
    parsed.workspaceId,
    accountEmail
      ? `${GOOGLE_PRODUCTS[parsed.product].label} (${accountEmail})`
      : parsed.name || GOOGLE_PRODUCTS[parsed.product].label,
    { type: parsed.product }
  );
  await pool.execute(
    `INSERT INTO workflow_credentials
      (id, workspace_id, name, type, secret_json, config_json, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      parsed.workspaceId,
      displayName,
      parsed.product,
      encryptSecret(tokenSecret),
      JSON.stringify({
        oauthAppMode: OAUTH_APP_MODE.PLATFORM_MANAGED,
        connected: true,
        ...(accountEmail ? { accountEmail } : {}),
        ...(gmailPermissions ? { gmailPermissions } : {}),
        ...(boundWorkflowId ? { workflowId: boundWorkflowId } : {}),
      }),
      createdBy,
    ]
  );
  hooks.logger({
    event: "oauth_credential_persisted",
    product: parsed.product,
    attemptId,
    stage: "oauth_credential_persisted",
    updatedExisting: false,
  });
  patchOauthAttempt(attemptId, {
    status: "succeeded",
    credentialId: id,
    stage: "oauth_attempt_completed",
    error: null,
  });
  hooks.logger({
    event: "oauth_attempt_completed",
    product: parsed.product,
    attemptId,
    stage: "oauth_attempt_completed",
    status: "succeeded",
  });
  return { credentialId: id, workspaceId: parsed.workspaceId, product: parsed.product };
};

const upsertGoogleOAuthCredential = async ({
  id,
  workspaceId,
  name,
  type,
  secret,
  createdBy,
}) => {
  if (!GOOGLE_TYPES.has(type)) {
    throw new Error(`Unsupported Google credential type: ${type}`);
  }
  const credId = id || uuidv4();
  if (hooks.credentialSaver && hooks.credentialResolver) {
    const stored = {
      id: credId,
      workspaceId,
      name,
      type,
      secret,
    };
    await hooks.credentialSaver(credId, secret, stored);
    return stored;
  }
  await pool.execute(
    `INSERT INTO workflow_credentials
      (id, workspace_id, name, type, secret_json, created_by)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE secret_json = VALUES(secret_json), name = VALUES(name)`,
    [credId, workspaceId, name, type, encryptSecret(secret), createdBy || null]
  );
  return { id: credId, workspaceId, name, type };
};

const testGoogleCredential = async (credentialId, authUser) => {
  const [rows] = await pool.execute(
    `SELECT * FROM workflow_credentials WHERE id = ?`,
    [credentialId]
  );
  if (!rows.length) {
    throw new AppError("Credential not found", 404, "NOT_FOUND");
  }
  await assertWorkspaceAccess(authUser, rows[0].workspace_id);
  const type = rows[0].type;
  if (!GOOGLE_TYPES.has(type)) {
    throw new AppError("Not a Google credential", 400, "VALIDATION_ERROR");
  }
  const probes = {
    google_gsc: "https://searchconsole.googleapis.com/webmasters/v3/sites",
    google_ga4:
      "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=1",
    google_gmail: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    google_sheets: null,
    google_ads:
      `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}/customers:listAccessibleCustomers`,
  };
  if (!probes[type]) {
    const secret = decryptSecret(rows[0].secret_json);
    let cfg = {};
    try {
      cfg = rows[0].config_json
        ? typeof rows[0].config_json === "object"
          ? rows[0].config_json
          : JSON.parse(rows[0].config_json)
        : {};
    } catch {
      cfg = {};
    }
    await getValidAccessToken(secret, cfg);
    return { ok: true, type };
  }
  await googleApiRequest({
    credentialId,
    workspaceId: rows[0].workspace_id,
    requiredType: type,
    url: probes[type],
    method: "GET",
    timeoutMs: 15000,
  });
  return { ok: true, type };
};

const allowedFrontendOrigins = () =>
  String(config.cors?.origin || process.env.CORS_ORIGIN || "http://localhost:3001")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter((s) => /^https?:\/\/[^/\s]+$/i.test(s));

const sanitizeCallbackError = (err) => {
  const code = err && err.code != null ? String(err.code) : "";
  const raw = err && err.message ? String(err.message) : "OAuth failed";
  if (/GOOGLE_OAUTH_CLIENT|process\.env|CLIENT_SECRET|CLIENT_ID\s*\//i.test(raw)) {
    return "Google sign-in is not available on this OpsAi instance yet. Please contact your workspace administrator.";
  }
  // Preserve actionable Google/Gmail scope messages; scrub only raw token material.
  if (
    /gmail api|gmail scope|access_denied|insufficient.?permission|enable the gmail/i.test(
      raw
    )
  ) {
    return raw.slice(0, 220);
  }
  if (/token|bearer|secret|authorization|refresh/i.test(raw)) {
    return "Google connect failed";
  }
  if (
    code === "GOOGLE_OAUTH_STATE" ||
    code === "GOOGLE_OAUTH_NOT_CONFIGURED" ||
    code === "GOOGLE_OAUTH_APP_REQUIRED" ||
    code === "GOOGLE_OAUTH_FAILED" ||
    code === "GOOGLE_OAUTH_SCOPES" ||
    code === "GOOGLE_FORBIDDEN" ||
    code.startsWith("GOOGLE_")
  ) {
    return raw;
  }
  // Foreign-key / DB identity failures should not leak SQL.
  if (/foreign key|created_by|ER_NO_REFERENCED/i.test(raw)) {
    return "Google connect failed — signed-in user could not be saved. Sign out and back into OpsAi, then try again.";
  }
  return "Google connect failed";
};

const oauthCallbackHtml = ({ ok, credentialId, error }) => {
  const payload = ok
    ? { type: "opsai-google-oauth", ok: true, credentialId }
    : { type: "opsai-google-oauth", ok: false, error: String(error || "OAuth failed") };
  const json = JSON.stringify(payload);
  const origins = JSON.stringify(allowedFrontendOrigins());
  const visible = ok
    ? "Google connected. You can close this window."
    : `Google connect failed: ${payload.error || "OAuth failed"}`;
  // Visible text is in HTML (not only JS) so Helmet CSP cannot leave a blank page.
  // Always postMessage when opener exists; also try opener-less broadcast via
  // storage for same-site edge cases (cross-origin localStorage is ignored).
  return `<!doctype html><html><head><meta charset="utf-8"><title>OpsAi Google OAuth</title></head><body>
<p id="msg">${visible.replace(/</g, "&lt;")}</p>
<script>
(function(){
  var payload = ${json};
  var origins = ${origins};
  var msg = document.getElementById("msg");
  var posted = false;
  function postAll(target) {
    if (!target) return;
    origins.forEach(function(origin){
      try { target.postMessage(payload, origin); posted = true; } catch (e) {}
    });
  }
  postAll(window.opener);
  // Some browsers keep opener but drop event.source identity after Google COOP.
  try {
    if (window.opener && window.opener !== window) {
      origins.forEach(function(origin){
        try { window.opener.postMessage(payload, origin); posted = true; } catch (e) {}
      });
    }
  } catch (e) {}
  if (!posted && msg) {
    msg.innerText = payload.ok
      ? "Google connected. Return to OpsAi — if the editor still says Connecting, click Try again or refresh the connection list."
      : ("Google connect failed: " + (payload.error || ""));
  }
  setTimeout(function(){ try { window.close(); } catch (e) {} }, 1500);
})();
</script>
</body></html>`;
};

/** Override Helmet so OAuth popup callback scripts can run and keep opener. */
const applyOAuthPopupResponseHeaders = (res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'"
  );
  res.setHeader("Cross-Origin-Opener-Policy", "unsafe-none");
};

module.exports = {
  GOOGLE_PRODUCTS,
  GOOGLE_TYPES,
  GMAIL_PERMISSION_OPTIONS,
  OAUTH_APP_MODE,
  AUTH_URL,
  TOKEN_URL,
  DEFAULT_TIMEOUT_MS,
  withGoogleOAuthTestHooks,
  signState,
  verifyState,
  GOOGLE_ADS_API_VERSION,
  sanitizeGoogleError,
  describeGoogleAdsError,
  annotateGoogleAdsError,
  presentGoogleAdsPermissionError,
  redactLog,
  encryptGoogleSecret,
  decryptGoogleSecret,
  refreshAccessToken,
  getValidAccessToken,
  googleAuthorizedFetch,
  googleApiRequest,
  logOauthStage: (fields) => hooks.logger(redactLog(fields || {})),
  startGoogleOAuth,
  finishGoogleOAuth,
  consumeOauthNonce,
  resetOauthNonceStore,
  getGoogleOAuthAttemptStatus,
  patchOauthAttempt,
  resetOauthAttemptStore,
  sanitizeCallbackError,
  allowedFrontendOrigins,
  normalizeSelectedGmailPermissions,
  scopesFromGmailPermissions,
  scopesForProduct,
  upsertGoogleOAuthCredential,
  testGoogleCredential,
  oauthCallbackHtml,
  applyOAuthPopupResponseHeaders,
  loadCredential,
  saveCredentialSecret,
  markGoogleCredentialReconnectRequired,
  isGoogleAuthFailure,
  resolveOAuthApp,
  redirectUri,
  platformClientConfigured,
  clientConfig,
  requireClientConfig,
};
