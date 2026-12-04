/**
 * M13.2.12 — Provider-independent native post extraction (Stage 1).
 * Extracts explicitly published business info from original post content.
 * No paid API calls. Never invents emails/phones/websites.
 */

const asString = (v) => {
  if (v == null) return null;
  const t = String(v).trim();
  return t || null;
};

const EMAIL_RE =
  /\b([a-z0-9][a-z0-9._%+-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,})\b/gi;

const BUSINESS_EMAIL_CONTEXT_RE =
  /\b(?:send(?:\s+your)?(?:\s+agency)?(?:\s+profile)?(?:\s+to)?|email(?:\s+your)?(?:\s+proposal|\s+portfolio|\s+quotation|\s+quote|\s+application)?(?:\s+to)?|contact(?:\s+us)?(?:\s+at)?|share(?:\s+your)?(?:\s+portfolio|\s+proposal)?(?:\s+at|\s+to)?|submit(?:\s+your)?(?:\s+application|\s+proposal|\s+quotation)?(?:\s+to)?|proposals?(?:\s+to|\s+at)|reach(?:\s+us)?(?:\s+at)?|write(?:\s+to)?|drop(?:\s+an?\s+email)?(?:\s+at|\s+to)?|inquiries?(?:\s+to|\s+at)?|enquire(?:\s+at)?|business(?:\s+enquir(?:y|ies))?(?:\s+to|\s+at)?)\b/i;

const SOCIAL_HOST_RE =
  /(?:linkedin\.com|facebook\.com|fb\.com|instagram\.com|twitter\.com|x\.com|youtube\.com|youtu\.be|tiktok\.com|t\.co|bit\.ly|tinyurl\.com|goo\.gl|lnkd\.in)/i;

const URL_RE =
  /\b((?:https?:\/\/)?(?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?:\/[^\s<>"']*)?)\b/gi;

const WEBSITE_CONTEXT_RE =
  /\b(?:(?:our|company|business|brand|official)\s+website(?:\s+is)?|website(?:\s*:|\s+is)|visit(?:\s+us)?(?:\s+at)?|web(?:site)?(?:\s*:))\b/i;

const PHONE_CANDIDATE_RE =
  /(?:\+|00)?[\d][\d\s()./-]{7,18}\d/g;

const BUSINESS_PHONE_CONTEXT_RE =
  /\b(?:call(?:\s+us)?|whatsapp|mobile|phone|contact(?:\s+number|\s+us)?|reach(?:\s+us)?(?:\s+on|\s+at)?|tel(?:ephone)?)\b/i;

const normalizeEmail = (email) =>
  String(email || "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");

const isPlausibleEmail = (email) => {
  const e = normalizeEmail(email);
  if (!e || e.length > 254) return false;
  if (!/^[a-z0-9][a-z0-9._%+-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(e)) {
    return false;
  }
  // Reject image/asset-looking and example domains.
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(e)) return false;
  if (/@(?:example|test|localhost|email\.com|domain\.com)$/i.test(e)) return false;
  return true;
};

const contextWindow = (text, index, len, before = 80, after = 40) => {
  const start = Math.max(0, index - before);
  const end = Math.min(text.length, index + len + after);
  return text.slice(start, end);
};

/**
 * Extract business emails with role/provenance. Never invents addresses.
 */
const extractBusinessEmails = (content) => {
  const text = String(content || "");
  if (!text.trim()) return [];
  const found = [];
  const seen = new Set();
  let m;
  const re = new RegExp(EMAIL_RE.source, EMAIL_RE.flags);
  while ((m = re.exec(text)) !== null) {
    const raw = m[1] || m[0];
    const email = normalizeEmail(raw);
    if (!isPlausibleEmail(email) || seen.has(email)) continue;
    seen.add(email);
    const window = contextWindow(text, m.index, raw.length);
    const contextual = BUSINESS_EMAIL_CONTEXT_RE.test(window);
    const role = contextual
      ? "proposal_or_enquiry_contact"
      : "explicit_email_in_post";
    found.push({
      email,
      role,
      contextual,
      provenance: "post_content",
      verificationStatus: "syntactic_only",
      sourceSnippet: window.replace(/\s+/g, " ").trim().slice(0, 160),
    });
  }
  // Prefer contextual business emails first.
  found.sort((a, b) => Number(b.contextual) - Number(a.contextual));
  return found;
};

const normalizeWebsiteUrl = (raw) => {
  let s = String(raw || "")
    .trim()
    .replace(/[),.;:!?"']+$/g, "");
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!u.hostname || !u.hostname.includes(".")) return null;
    if (SOCIAL_HOST_RE.test(u.hostname)) return null;
    // Drop bare TLDs / IP-only noise.
    if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) return null;
    u.hash = "";
    // Normalize trailing slash on root.
    if (u.pathname === "/") u.pathname = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
};

const domainOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Extract company website candidates from post content.
 */
const extractCompanyWebsites = (content, { companyHint = null } = {}) => {
  const text = String(content || "");
  if (!text.trim()) return [];
  const found = [];
  const seen = new Set();
  let m;
  const re = new RegExp(URL_RE.source, URL_RE.flags);
  while ((m = re.exec(text)) !== null) {
    const raw = m[1] || m[0];
    // Skip emails mistaken as URLs.
    if (raw.includes("@")) continue;
    const url = normalizeWebsiteUrl(raw);
    if (!url) continue;
    const host = domainOf(url);
    if (!host || seen.has(host)) continue;
    const window = contextWindow(text, m.index, raw.length, 100, 20);
    const contextual = WEBSITE_CONTEXT_RE.test(window);
    // Bare domains without protocol need stronger context or company hint.
    const hadProtocol = /^https?:\/\//i.test(raw) || /^www\./i.test(raw);
    const hint = String(companyHint || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");
    const hostCompact = host.replace(/[^a-z0-9]+/g, "");
    const associatesWithHint =
      hint.length >= 4 &&
      (hostCompact.includes(hint.slice(0, Math.min(12, hint.length))) ||
        hint.includes(hostCompact.slice(0, Math.min(12, hostCompact.length))));
    if (!contextual && !hadProtocol && !associatesWithHint) continue;
    // Reject when clearly an article / share link without company context.
    if (!contextual && /\/(?:posts?|articles?|pulse|feed)\b/i.test(url)) continue;
    seen.add(host);
    found.push({
      website: url,
      domain: host,
      contextual,
      associatesWithHint,
      provenance: "post_content",
      verificationStatus: "syntactic_only",
      confidence:
        contextual || associatesWithHint ? "high" : hadProtocol ? "medium" : "low",
      sourceSnippet: window.replace(/\s+/g, " ").trim().slice(0, 160),
    });
  }
  found.sort((a, b) => {
    const rank = (x) =>
      (x.contextual ? 4 : 0) + (x.associatesWithHint ? 2 : 0) + (x.confidence === "high" ? 1 : 0);
    return rank(b) - rank(a);
  });
  return found;
};

const digitsOnly = (s) => String(s || "").replace(/\D/g, "");

const isNumericFalsePositive = (raw, fullText, index) => {
  const digits = digitsOnly(raw);
  if (digits.length < 8 || digits.length > 15) return true;
  const window = contextWindow(fullText, index, raw.length, 40, 40).toLowerCase();
  if (
    /\b(?:budget|usd|inr|eur|gbp|rs\.?|\$|₹|lakh|lac|crore|million|thousand|employees?|headcount|founded|year|postal|zip|order\s*#|ref(?:erence)?|invoice|gstin|pincode)\b/i.test(
      window
    )
  ) {
    // Allow if phone context is also strong.
    if (!BUSINESS_PHONE_CONTEXT_RE.test(window)) return true;
  }
  // Dates / years
  if (/^(19|20)\d{2}$/.test(digits)) return true;
  // Budget-like with currency adjacent without phone words
  if (
    /(?:[$€£¥₹]|usd|inr)\s*$/i.test(fullText.slice(Math.max(0, index - 6), index)) &&
    !BUSINESS_PHONE_CONTEXT_RE.test(window)
  ) {
    return true;
  }
  return false;
};

/**
 * Extract business phone numbers with context. Never invents country codes.
 */
const extractBusinessPhones = (content) => {
  const text = String(content || "");
  if (!text.trim()) return [];
  const found = [];
  const seen = new Set();
  let m;
  const re = new RegExp(PHONE_CANDIDATE_RE.source, "g");
  while ((m = re.exec(text)) !== null) {
    const raw = m[0].trim();
    if (isNumericFalsePositive(raw, text, m.index)) continue;
    const digits = digitsOnly(raw);
    if (seen.has(digits)) continue;
    const window = contextWindow(text, m.index, raw.length);
    const contextual = BUSINESS_PHONE_CONTEXT_RE.test(window);
    // Require phone context OR international prefix to reduce noise.
    if (!contextual && !/^\+|00/.test(raw.trim())) continue;
    seen.add(digits);
    found.push({
      phone: raw.replace(/\s+/g, " ").trim(),
      digits,
      contextual,
      provenance: "post_content",
      verificationStatus: "syntactic_only",
      sourceSnippet: window.replace(/\s+/g, " ").trim().slice(0, 160),
    });
  }
  found.sort((a, b) => Number(b.contextual) - Number(a.contextual));
  return found;
};

const COMPANY_PATTERNS = [
  /\b(?:our company is|we are|we're)\s+([A-Z][A-Za-z0-9&.'\-\s]{1,60}?)(?:[,.]|\s+(?:looking|seeking|hiring|based|in|and)\b)/,
  /\bat\s+([A-Z][A-Za-z0-9&.'\-]{1,40}(?:\s+[A-Z][A-Za-z0-9&.'\-]{1,30}){0,3})\b/,
  /\b(?:i am|i'm)\s+(?:the\s+)?(?:founder|ceo|co-founder|director|owner)\s+of\s+([A-Z][A-Za-z0-9&.'\-\s]{1,60}?)(?:[,.]|\s+(?:and|looking|seeking)\b|$)/i,
  /\b(?:looking for|seeking|need)\s+(?:an?\s+)?(?:agency|partner|vendor|freelancer).{0,40}\bfor\s+([A-Z][A-Za-z0-9&.'\-\s]{1,60}?)(?:[.!]|$)/i,
  /\bon behalf of\s+([A-Z][A-Za-z0-9&.'\-\s]{1,60}?)(?:[,.]|\s+(?:we|who|looking)\b|$)/i,
];

/**
 * Extract company name candidates with relationship labels.
 */
const extractCompanyNameCandidates = (content) => {
  const text = String(content || "");
  if (!text.trim()) return [];
  const out = [];
  const seen = new Set();
  for (const re of COMPANY_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const name = asString(m[1]);
    if (!name || name.length < 2 || name.length > 80) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    let relationship = "mentioned_company";
    const full = m[0].toLowerCase();
    if (/on behalf of/.test(full)) relationship = "represented_client";
    else if (/for\s/.test(full) && /looking|seeking|need/.test(full))
      relationship = "requesting_business";
    else if (/founder|ceo|co-founder|director|owner/.test(full))
      relationship = "author_employer";
    else if (/our company is|we are|we're|at\s/.test(full))
      relationship = "author_employer_candidate";
    out.push({
      name,
      relationship,
      provenance: "post_content",
      confidence:
        relationship === "represented_client" ||
        relationship === "requesting_business"
          ? "medium"
          : "medium",
      verified: false,
    });
  }
  return out;
};

const DESIGNATION_PATTERNS = [
  /\b(?:i am|i'm|as)\s+(?:the\s+)?(founder|co-founder|ceo|cto|cmo|coo|director|owner|head of [a-z ]{2,30}|vp(?:\s+of)?\s+[a-z ]{2,30}|vice president(?:\s+of)?\s+[a-z ]{2,30}|marketing manager|brand manager|product manager)\b/i,
  /\b(?:my role is|designation\s*:)\s*([A-Za-z][A-Za-z0-9 /&-]{2,40})/i,
];

const extractExplicitDesignation = (content) => {
  const text = String(content || "");
  for (const re of DESIGNATION_PATTERNS) {
    const m = text.match(re);
    if (m) {
      const d = asString(m[1]);
      if (d) return { designation: d, provenance: "post_content", verified: false };
    }
  }
  return null;
};

/**
 * Build a patch + candidates from post content for requested missing fields.
 */
const extractFromPostContent = (content, { missingFields, item } = {}) => {
  const missing = new Set(missingFields || []);
  const patch = {};
  const fieldMeta = {};
  const candidates = {};
  const retrievedAt = new Date().toISOString();
  const text = String(content || item?.content || "");
  const companyHint =
    item?.author?.company ||
    item?.company?.name ||
    item?.author?.name ||
    null;

  const mark = (path, value, meta = {}) => {
    if (!missing.has(path)) return;
    if (value == null || value === "") return;
    patch[path] = value;
    fieldMeta[path] = {
      provider: "opsai_native",
      sourceReference: "post_content",
      retrievedAt,
      matchConfidence: meta.matchConfidence || "medium",
      verificationStatus: meta.verificationStatus || "syntactic_only",
      valueKind: meta.valueKind || "extracted",
      role: meta.role || null,
      note: meta.note || null,
    };
  };

  const emails = extractBusinessEmails(text);
  candidates.emails = emails;
  if (missing.has("contact.workEmail") && emails.length) {
    const best = emails[0];
    mark("contact.workEmail", best.email, {
      matchConfidence: best.contextual ? "high" : "medium",
      verificationStatus: "syntactic_only",
      role: best.role,
      note:
        best.role === "proposal_or_enquiry_contact"
          ? "Business/proposal enquiry email from post — not labeled as author personal work email"
          : "Explicit email in post content",
      valueKind: "extracted",
    });
  }

  const websites = extractCompanyWebsites(text, { companyHint });
  candidates.websites = websites;
  if (missing.has("company.website") && websites.length) {
    const best = websites[0];
    if (best.confidence !== "low") {
      mark("company.website", best.website, {
        matchConfidence: best.confidence,
        verificationStatus: "syntactic_only",
        note: "Company website extracted from post content",
      });
    }
  }

  const phones = extractBusinessPhones(text);
  candidates.phones = phones;
  if (missing.has("contact.phone") && phones.length) {
    const best = phones[0];
    mark("contact.phone", best.phone, {
      matchConfidence: best.contextual ? "high" : "medium",
      verificationStatus: "syntactic_only",
      note: "Business contact number from post content",
    });
  }

  const companies = extractCompanyNameCandidates(text);
  candidates.companies = companies;
  if (missing.has("author.company") && companies.length) {
    const employer = companies.find(
      (c) =>
        c.relationship === "author_employer" ||
        c.relationship === "author_employer_candidate"
    );
    if (employer) {
      mark("author.company", employer.name, {
        matchConfidence: "medium",
        verificationStatus: "unverified_candidate",
        note: `Extracted as ${employer.relationship}; not overwritten if verified employer exists`,
      });
    }
  }
  // Represented client / requesting business → candidate only (never overwrite author.company).
  const client = companies.find(
    (c) =>
      c.relationship === "represented_client" ||
      c.relationship === "requesting_business"
  );
  if (client) {
    candidates.requestingBusiness = client;
  }

  if (missing.has("author.headline")) {
    const des = extractExplicitDesignation(text);
    candidates.designation = des;
    if (des) {
      mark("author.headline", des.designation, {
        matchConfidence: "medium",
        verificationStatus: "unverified_candidate",
        note: "Explicit designation from post content",
      });
    }
  }

  return {
    patch,
    fieldMeta,
    candidates,
    lookups: 0,
    provider: "opsai_native",
    extractedFieldCount: Object.keys(patch).length,
  };
};

module.exports = {
  extractFromPostContent,
  extractBusinessEmails,
  extractCompanyWebsites,
  extractBusinessPhones,
  extractCompanyNameCandidates,
  extractExplicitDesignation,
  normalizeEmail,
  normalizeWebsiteUrl,
  isPlausibleEmail,
};
