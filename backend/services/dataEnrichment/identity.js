/**
 * Identity resolution for Data Enrichment — prevent incorrect matches (M13.1).
 */

const { getPath } = require("./paths");

const asString = (v) => {
  if (v == null) return null;
  const t = String(v).trim();
  return t || null;
};

const normalizeDomain = (raw) => {
  const text = asString(raw);
  if (!text) return null;
  try {
    const withProto = /^https?:\/\//i.test(text) ? text : `https://${text}`;
    const host = new URL(withProto).hostname.replace(/^www\./i, "").toLowerCase();
    return host || null;
  } catch {
    return text
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .split("/")[0]
      .toLowerCase() || null;
  }
};

const isPersonLinkedIn = (url) => /linkedin\.com\/in\//i.test(String(url || ""));
const isCompanyLinkedIn = (url) =>
  /linkedin\.com\/(?:company|school)\//i.test(String(url || ""));

/**
 * Resolve enrichment identity from mapped input + raw item.
 */
const resolveIdentity = (mapped = {}, item = {}) => {
  const fullName = asString(mapped.fullName || getPath(item, "author.name"));
  const personUrl = asString(
    mapped.linkedinProfileUrl || getPath(item, "author.profileUrl")
  );
  const companyName = asString(
    mapped.companyName ||
      getPath(item, "author.company") ||
      getPath(item, "company.name")
  );
  const companyWebsite = asString(
    mapped.companyWebsite || getPath(item, "company.website")
  );
  const companyLinkedInUrl = asString(
    mapped.companyLinkedInUrl || getPath(item, "company.linkedinUrl")
  );
  const workEmail = asString(
    mapped.workEmail || getPath(item, "contact.workEmail")
  );
  const domain =
    normalizeDomain(companyWebsite) ||
    (workEmail && workEmail.includes("@")
      ? workEmail.split("@")[1].toLowerCase()
      : null);

  const personLinkedIn = personUrl && isPersonLinkedIn(personUrl) ? personUrl : null;
  const companyLinkedIn =
    (companyLinkedInUrl && isCompanyLinkedIn(companyLinkedInUrl)
      ? companyLinkedInUrl
      : null) ||
    (personUrl && isCompanyLinkedIn(personUrl) ? personUrl : null);

  // Person identity: stable profile URL, or name + org signal. Name alone is ambiguous.
  let personStatus = "unresolved";
  let personConfidence = "none";
  if (personLinkedIn) {
    personStatus = "resolved";
    personConfidence = "high";
  } else if (fullName && (domain || companyName || workEmail)) {
    personStatus = "resolved";
    personConfidence = domain || workEmail ? "medium" : "low";
  } else if (fullName) {
    personStatus = "ambiguous";
    personConfidence = "none";
  }

  // Company identity: domain or company LinkedIn preferred. Name alone = review.
  let companyStatus = "unresolved";
  let companyConfidence = "none";
  if (domain || companyLinkedIn) {
    companyStatus = "resolved";
    companyConfidence = domain ? "high" : "medium";
  } else if (companyName) {
    companyStatus = "ambiguous";
    companyConfidence = "low";
  }

  return {
    fullName,
    personLinkedInUrl: personLinkedIn,
    companyName,
    companyWebsite,
    companyLinkedInUrl: companyLinkedIn,
    workEmail,
    domain,
    person: { status: personStatus, confidence: personConfidence },
    company: { status: companyStatus, confidence: companyConfidence },
    sourcePostUrl: asString(
      mapped.sourcePostUrl || getPath(item, "sourcePostUrl")
    ),
    requirementContent: asString(
      mapped.requirementContent || getPath(item, "content")
    ),
  };
};

const personLookupAllowed = (identity) =>
  identity?.person?.status === "resolved";

const companyLookupAllowed = (identity) =>
  identity?.company?.status === "resolved";

module.exports = {
  resolveIdentity,
  personLookupAllowed,
  companyLookupAllowed,
  normalizeDomain,
  isPersonLinkedIn,
  isCompanyLinkedIn,
  asString,
};
