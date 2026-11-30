/**
 * Apollo.ai enrichment adapter (M13.1).
 * Verified endpoints:
 *   POST https://api.apollo.io/api/v1/people/match
 *   GET  https://api.apollo.io/api/v1/organizations/enrich
 * Auth: x-api-key header.
 * Defaults: reveal_personal_emails=false, reveal_phone_number=false.
 * Live HTTP only when fetchImpl / allowLive is provided — offline uses fixtures.
 */

const AppError = require("../../../utils/AppError");
const { PROVIDERS } = require("../constants");
const { cacheKey, getCached, setCached } = require("../cache");
const {
  personLookupAllowed,
  companyLookupAllowed,
  asString,
} = require("../identity");

const APOLLO = PROVIDERS.apollo;

const extractApiKey = (credential) => {
  const secret = credential?.secret || credential || {};
  return String(
    secret.apiKey || secret.api_key || secret.token || secret.accessToken || ""
  ).trim();
};

const apolloError = (message, code, status = 400) =>
  new AppError(message, status, code);

/**
 * Map Apollo person → enrichment patch (professional fields only).
 */
const mapPerson = (person, { includeEmail, includePhone } = {}) => {
  if (!person || typeof person !== "object") return { patch: {}, fieldMeta: {} };
  const patch = {};
  const fieldMeta = {};
  const retrievedAt = new Date().toISOString();
  const confidence = asString(person.match_confidence) || "medium";
  const org =
    person.organization && typeof person.organization === "object"
      ? person.organization
      : {};

  const mark = (path, value, extra = {}) => {
    if (value == null || value === "") return;
    patch[path] = value;
    fieldMeta[path] = {
      provider: "apollo",
      sourceReference: person.id ? `apollo:person:${person.id}` : "apollo:people/match",
      retrievedAt,
      matchConfidence: confidence,
      verificationStatus: "unverified",
      valueKind: "confirmed",
      ...extra,
    };
  };

  mark("author.headline", asString(person.title));
  mark(
    "author.company",
    asString(org.name || person.organization_name)
  );
  mark(
    "author.location",
    asString(
      [person.city, person.state, person.country].filter(Boolean).join(", ") ||
        person.formatted_address
    )
  );
  mark("company.website", asString(org.website_url || org.primary_domain));
  mark("company.linkedinUrl", asString(org.linkedin_url));
  mark("company.industry", asString(org.industry));
  mark(
    "company.employeeSize",
    asString(
      org.estimated_num_employees != null
        ? String(org.estimated_num_employees)
        : org.employee_count
    ),
    { valueKind: org.estimated_num_employees != null ? "estimated" : "confirmed" }
  );
  mark("company.foundedYear", asString(org.founded_year));
  // Revenue is estimated in Apollo — never label as confirmed annual turnover.
  if (org.annual_revenue != null || org.annual_revenue_printed) {
    mark(
      "company.annualTurnover",
      asString(
        org.annual_revenue_printed ||
          (org.annual_revenue != null ? String(org.annual_revenue) : null)
      ),
      {
        valueKind: "estimated",
        verificationStatus: "estimated",
        currency: asString(org.annual_revenue_currency) || null,
      }
    );
  }
  mark("company.description", asString(org.short_description || org.seo_description));

  if (includeEmail) {
    const email = asString(person.email);
    // Never treat as verified unless Apollo email_status says verified.
    if (email && /@/.test(email)) {
      const status = String(person.email_status || "").toLowerCase();
      mark("contact.workEmail", email, {
        verificationStatus:
          status === "verified" ? "verified" : status || "unverified",
      });
    }
  }
  if (includePhone) {
    // Only corporate/public numbers — never mobile unless explicitly allowed (default off).
    const phone = asString(
      person.sanitized_phone ||
        org.phone ||
        org.primary_phone?.number ||
        person.organization?.phone
    );
    if (phone) {
      mark("contact.phone", phone, {
        verificationStatus: "unverified",
        note: "Public/business phone only; mobile reveal disabled by default.",
      });
    }
  }

  return { patch, fieldMeta, matchConfidence: confidence };
};

const mapOrganization = (org) => {
  if (!org || typeof org !== "object") return { patch: {}, fieldMeta: {} };
  const patch = {};
  const fieldMeta = {};
  const retrievedAt = new Date().toISOString();
  const mark = (path, value, extra = {}) => {
    if (value == null || value === "") return;
    patch[path] = value;
    fieldMeta[path] = {
      provider: "apollo",
      sourceReference: org.id ? `apollo:org:${org.id}` : "apollo:organizations/enrich",
      retrievedAt,
      matchConfidence: "high",
      verificationStatus: "unverified",
      valueKind: "confirmed",
      ...extra,
    };
  };
  mark("author.company", asString(org.name));
  mark("company.website", asString(org.website_url || org.primary_domain));
  mark("company.linkedinUrl", asString(org.linkedin_url));
  mark("company.industry", asString(org.industry));
  mark(
    "company.employeeSize",
    asString(
      org.estimated_num_employees != null
        ? String(org.estimated_num_employees)
        : null
    ),
    { valueKind: "estimated" }
  );
  mark("company.foundedYear", asString(org.founded_year));
  if (org.annual_revenue != null || org.annual_revenue_printed) {
    mark(
      "company.annualTurnover",
      asString(
        org.annual_revenue_printed ||
          (org.annual_revenue != null ? String(org.annual_revenue) : null)
      ),
      {
        valueKind: "estimated",
        verificationStatus: "estimated",
        currency: asString(org.annual_revenue_currency) || null,
      }
    );
  }
  mark("company.description", asString(org.short_description || org.seo_description));
  const phone = asString(org.phone || org.primary_phone?.number);
  if (phone) {
    mark("contact.phone", phone, {
      note: "Organization corporate phone",
    });
  }
  return { patch, fieldMeta };
};

const defaultFetch = (...args) => fetch(...args);

const requestApollo = async ({
  method,
  url,
  apiKey,
  body,
  fetchImpl,
}) => {
  const fetchFn = fetchImpl || defaultFetch;
  const res = await fetchFn(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-cache",
      "x-api-key": apiKey,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (res.status === 401 || res.status === 403) {
    throw apolloError(
      "Apollo API key is invalid or not authorized for this enrichment endpoint.",
      "DATA_ENRICHMENT_APOLLO_UNAUTHORIZED",
      401
    );
  }
  if (res.status === 429) {
    throw apolloError(
      "Apollo rate limit exceeded. Reduce request volume or wait for the limit window to reset.",
      "DATA_ENRICHMENT_APOLLO_RATE_LIMIT",
      429
    );
  }
  if (!res.ok) {
    const msg =
      json?.message ||
      json?.error ||
      json?.error_details?.message ||
      `Apollo request failed (${res.status}).`;
    throw apolloError(msg, "DATA_ENRICHMENT_APOLLO_ERROR", res.status >= 500 ? 502 : 400);
  }
  return json;
};

/**
 * Enrich via Apollo. When allowLive is false, only fixturePerson/fixtureOrg are used.
 */
const enrichApollo = async ({
  identity,
  missingFields,
  credential,
  workspaceId,
  cacheTtlMs,
  allowLive = false,
  fetchImpl = null,
  fixturePerson = null,
  fixtureOrg = null,
  revealPersonalEmails = false,
  revealPhoneNumber = false,
}) => {
  const apiKey = extractApiKey(credential);
  if (allowLive && !apiKey && !fixturePerson && !fixtureOrg) {
    throw apolloError(
      "Connect an Apollo API key credential to run Apollo enrichment.",
      "DATA_ENRICHMENT_APOLLO_CREDENTIAL_REQUIRED"
    );
  }

  const missing = missingFields || [];
  const needsPerson = missing.some((f) =>
    /^(author\.(headline|company|location)|contact\.(workEmail|phone))$/.test(f)
  );
  const needsCompany = missing.some((f) => f.startsWith("company."));

  let patch = {};
  let fieldMeta = {};
  let lookups = 0;
  let personResult = null;
  let orgResult = null;
  const statuses = [];

  if (needsPerson) {
    if (!personLookupAllowed(identity)) {
      statuses.push({
        kind: "person",
        status: identity.person?.status || "unresolved",
        reason: "ambiguous_or_missing_person_identity",
      });
    } else {
      const idKey =
        identity.personLinkedInUrl ||
        `${identity.fullName}|${identity.domain || identity.companyName || ""}`;
      const cKey = cacheKey({
        workspaceId,
        provider: "apollo",
        kind: "person",
        identityKey: idKey,
        fieldsKey: missing.filter((f) => f.startsWith("author.") || f.startsWith("contact.")).join(","),
      });
      const cached = getCached(cKey);
      if (cached) {
        personResult = cached;
        statuses.push({ kind: "person", status: "cache_hit" });
      } else if (fixturePerson) {
        personResult = fixturePerson;
        setCached(cKey, personResult, cacheTtlMs);
      } else if (allowLive) {
        lookups += 1;
        const body = {
          linkedin_url: identity.personLinkedInUrl || undefined,
          name: identity.fullName || undefined,
          organization_name: identity.companyName || undefined,
          domain: identity.domain || undefined,
          email: identity.workEmail || undefined,
          reveal_personal_emails: revealPersonalEmails === true,
          reveal_phone_number: revealPhoneNumber === true,
        };
        const json = await requestApollo({
          method: "POST",
          url: APOLLO.endpoints.peopleMatch,
          apiKey,
          body,
          fetchImpl,
        });
        personResult = json?.person || json;
        const confidence = String(personResult?.match_confidence || "").toLowerCase();
        if (!personResult || confidence === "none") {
          statuses.push({ kind: "person", status: "unmatched" });
          personResult = null;
        } else if (confidence === "low") {
          statuses.push({ kind: "person", status: "review", matchConfidence: "low" });
          // Still merge low-confidence demographics cautiously — email skipped unless verified.
        } else {
          statuses.push({ kind: "person", status: "matched", matchConfidence: confidence });
          setCached(cKey, personResult, cacheTtlMs);
        }
      } else {
        statuses.push({
          kind: "person",
          status: "skipped",
          reason: "live_apollo_disabled",
        });
      }

      if (personResult) {
        const mapped = mapPerson(personResult, {
          includeEmail: missing.includes("contact.workEmail"),
          includePhone: missing.includes("contact.phone") && revealPhoneNumber !== true
            ? true // corporate phone from org only; mapPerson won't use mobile without reveal
            : revealPhoneNumber === true,
        });
        // If confidence is low, drop contact fields to avoid wrong email assignment.
        if (String(personResult.match_confidence || "").toLowerCase() === "low") {
          delete mapped.patch["contact.workEmail"];
          delete mapped.patch["contact.phone"];
          delete mapped.fieldMeta["contact.workEmail"];
          delete mapped.fieldMeta["contact.phone"];
        }
        patch = { ...patch, ...mapped.patch };
        fieldMeta = { ...fieldMeta, ...mapped.fieldMeta };
      }
    }
  }

  if (needsCompany) {
    if (!companyLookupAllowed(identity) && !patch["company.website"]) {
      // If person org already filled company fields, skip separate org call when possible.
      const stillMissingCompany = missing.filter(
        (f) => f.startsWith("company.") && patch[f] == null
      );
      if (stillMissingCompany.length && !companyLookupAllowed(identity)) {
        statuses.push({
          kind: "company",
          status: identity.company?.status || "unresolved",
          reason: "ambiguous_or_missing_company_identity",
        });
      }
    } else {
      const stillMissingCompany = missing.filter(
        (f) => f.startsWith("company.") && patch[f] == null
      );
      if (stillMissingCompany.length) {
        const idKey =
          identity.domain ||
          identity.companyLinkedInUrl ||
          identity.companyName ||
          "";
        const cKey = cacheKey({
          workspaceId,
          provider: "apollo",
          kind: "company",
          identityKey: idKey,
          fieldsKey: stillMissingCompany.join(","),
        });
        const cached = getCached(cKey);
        if (cached) {
          orgResult = cached;
          statuses.push({ kind: "company", status: "cache_hit" });
        } else if (fixtureOrg) {
          orgResult = fixtureOrg;
          setCached(cKey, orgResult, cacheTtlMs);
        } else if (allowLive && companyLookupAllowed(identity)) {
          lookups += 1;
          const params = new URLSearchParams();
          if (identity.domain) params.set("domain", identity.domain);
          if (identity.companyLinkedInUrl)
            params.set("linkedin_url", identity.companyLinkedInUrl);
          if (identity.companyWebsite)
            params.set("website", identity.companyWebsite);
          if (identity.companyName) params.set("name", identity.companyName);
          const url = `${APOLLO.endpoints.organizationEnrich}?${params.toString()}`;
          const json = await requestApollo({
            method: "GET",
            url,
            apiKey,
            fetchImpl,
          });
          orgResult = json?.organization || json;
          if (!orgResult || (!orgResult.id && !orgResult.name && !orgResult.primary_domain)) {
            statuses.push({ kind: "company", status: "unmatched" });
            orgResult = null;
          } else {
            statuses.push({ kind: "company", status: "matched" });
            setCached(cKey, orgResult, cacheTtlMs);
          }
        } else if (!allowLive) {
          statuses.push({
            kind: "company",
            status: "skipped",
            reason: "live_apollo_disabled",
          });
        }

        if (orgResult) {
          const mapped = mapOrganization(orgResult);
          // Only fill still-missing keys
          for (const [k, v] of Object.entries(mapped.patch)) {
            if (patch[k] == null) patch[k] = v;
          }
          for (const [k, v] of Object.entries(mapped.fieldMeta)) {
            if (fieldMeta[k] == null) fieldMeta[k] = v;
          }
        }
      }
    }
  }

  return {
    patch,
    fieldMeta,
    lookups,
    provider: "apollo",
    statuses,
  };
};

const testApolloConnection = async ({ credential, fetchImpl }) => {
  const apiKey = extractApiKey(credential);
  if (!apiKey) {
    return { ok: false, code: "DATA_ENRICHMENT_APOLLO_CREDENTIAL_REQUIRED", message: "API key required." };
  }
  try {
    // Usage stats is a low-risk connectivity probe (0 credits per Apollo docs for manage/list-style; usage endpoint itself).
    await requestApollo({
      method: "GET",
      url: APOLLO.endpoints.usage,
      apiKey,
      fetchImpl,
    });
    return { ok: true, provider: "apollo" };
  } catch (err) {
    return {
      ok: false,
      code: err.code || "DATA_ENRICHMENT_APOLLO_ERROR",
      message: err.message || "Apollo connection failed.",
    };
  }
};

module.exports = {
  enrichApollo,
  mapPerson,
  mapOrganization,
  extractApiKey,
  testApolloConnection,
  APOLLO,
};
