const validateCreate = (req) => {
  const errors = [];
  const { name, workspaceId } = req.body || {};
  if (!name || !String(name).trim()) errors.push("name is required");
  if (!workspaceId) errors.push("workspaceId is required");
  return errors;
};

const validateUpdate = (req) => {
  const errors = [];
  const body = req.body || {};
  if (body.name !== undefined && !String(body.name).trim()) {
    errors.push("name cannot be empty");
  }
  if (
    body.status !== undefined &&
    !["draft", "active", "archived"].includes(body.status)
  ) {
    errors.push("status must be draft, active, or archived");
  }
  return errors;
};

const CREDENTIAL_SECRET_FIELDS = {
  bearer: ["token"],
  api_key_header: ["headerName", "value"],
  basic: ["username", "password"],
  query_param: ["paramName", "value"],
  oauth2: ["clientSecret"],
};

const validateCredential = (req) => {
  const errors = [];
  const { workspaceId, name, type, secret, config } = req.body || {};
  if (!workspaceId) errors.push("workspaceId is required");
  if (!name || !String(name).trim()) errors.push("name is required");

  const googleTypes = new Set([
    "google_gsc",
    "google_ga4",
    "google_gmail",
    "google_sheets",
    "google_ads",
  ]);
  if (type === "meta_ads") {
    errors.push("Use Connect with Meta. Do not paste a Meta access token.");
    return errors;
  }
  if (type === "instagram") {
    errors.push("Use Connect Instagram. Do not paste an Instagram access token.");
    return errors;
  }
  if (type === "facebook_page") {
    errors.push("Use Connect Facebook. Do not paste a Facebook Page access token.");
    return errors;
  }
  if (type === "apify") {
    if (!secret || typeof secret !== "object") {
      errors.push("secret is required");
      return errors;
    }
    const apiToken = String(
      secret.apiToken || secret.token || secret.accessToken || ""
    ).trim();
    if (!apiToken) {
      errors.push("secret.apiToken is required for apify credentials");
    }
    return errors;
  }
  if (type === "perigon") {
    if (!secret || typeof secret !== "object") {
      errors.push("secret is required");
      return errors;
    }
    const apiKey = String(
      secret.apiKey || secret.api_key || secret.token || secret.accessToken || ""
    ).trim();
    if (!apiKey) {
      errors.push("secret.apiKey is required for perigon credentials");
    }
    return errors;
  }
  if (type === "apollo" || type === "hunter") {
    if (!secret || typeof secret !== "object") {
      errors.push("secret is required");
      return errors;
    }
    const apiKey = String(
      secret.apiKey || secret.api_key || secret.token || secret.accessToken || ""
    ).trim();
    if (!apiKey) {
      errors.push(`secret.apiKey is required for ${type} credentials`);
    }
    return errors;
  }

  if (googleTypes.has(type)) {
    if (!secret || typeof secret !== "object") {
      errors.push("secret is required");
      return errors;
    }
    const mode = String(config?.oauthAppMode || "CUSTOM_APP").trim();
    if (mode === "CUSTOM_APP") {
      if (!String(config?.clientId || "").trim()) {
        errors.push("Client ID is required");
      }
      if (!String(secret.clientSecret || "").trim()) {
        errors.push("Client Secret is required");
      }
    }
    return errors;
  }

  const required = CREDENTIAL_SECRET_FIELDS[type];
  if (!required) {
    errors.push(
      `type must be one of: ${[
        ...Object.keys(CREDENTIAL_SECRET_FIELDS),
        ...googleTypes,
        "apify",
        "perigon",
      ].join(", ")}`
    );
    return errors;
  }
  if (!secret || typeof secret !== "object") {
    errors.push("secret is required");
    return errors;
  }
  for (const field of required) {
    if (!String(secret[field] ?? "").trim()) {
      errors.push(`secret.${field} is required for ${type} credentials`);
    }
  }
  if (type === "oauth2") {
    const oauth2 = require("../../services/genericOAuth2.service");
    const checked = oauth2.validateOAuth2Config(
      { ...(config || {}), clientSecret: secret.clientSecret },
      { requireSecret: true }
    );
    errors.push(...checked.errors);
  }
  return errors;
};

module.exports = {
  validateCreate,
  validateUpdate,
  validateCredential,
};
