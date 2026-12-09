/**
 * Common LinkedIn Lead Discovery result normalization.
 * Never fabricates unavailable fields.
 * M10.3.19: additive company / contact / requirement / sourcePlatform paths.
 * M10.3.20: richer budget extraction, company-page author mapping, content categories.
 */

const {
  matchKeywordsInText,
  matchMasterPhrases,
  dedupeMatchedPhrasesForOutput,
  resolveMatchedCategoryIds,
} = require("./keywordEngine");
const { CATEGORY_BY_ID } = require("./keywordLibrary");
const { SOURCE_PLATFORM } = require("./outputContract");
const {
  extractBusinessEmails,
  extractCompanyWebsites,
  extractBusinessPhones,
} = require("../dataEnrichment/nativePostExtraction");

const asString = (value) => {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
};

const asNumber = (value) => {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const isCompanyLinkedInUrl = (url) =>
  /linkedin\.com\/(?:company|school)\//i.test(String(url || ""));

const isPersonalLinkedInUrl = (url) =>
  /linkedin\.com\/in\//i.test(String(url || ""));

const normalizeLocationValue = (value) => {
  if (value == null) return null;
  if (typeof value === "string") return asString(value);
  if (typeof value === "object") {
    return asString(
      value.linkedinText ||
        value.text ||
        value.name ||
        value.city ||
        [value.city, value.country].filter(Boolean).join(", ")
    );
  }
  return null;
};

/**
 * Parse company name from a genuine headline when present
 * (e.g. "Founder at BrightCart", "CEO @ Acme").
 * Never invents a company that is not written in the headline.
 */
const extractCompanyFromHeadline = (headline) => {
  const text = asString(headline);
  if (!text) return null;
  const atMatch = text.match(
    /\b(?:at|@)\s+([A-Z0-9][\w.&'’-]{0,40}(?:\s+[A-Z0-9][\w.&'’-]{0,40}){0,4})\s*$/
  );
  if (atMatch) return asString(atMatch[1]);
  const pipeMatch = text.match(
    /\|\s*([A-Z0-9][\w.&'’-]{0,40}(?:\s+[A-Z0-9][\w.&'’-]{0,40}){0,4})\s*$/
  );
  if (pipeMatch) {
    const candidate = asString(pipeMatch[1]);
    // Avoid treating job titles after pipe as company ("VP | Marketing").
    if (
      candidate &&
      !/^(marketing|sales|growth|product|engineering|founder|ceo|cto|cmo|ops|operations)$/i.test(
        candidate
      )
    ) {
      return candidate;
    }
  }
  return null;
};

const isListMarkerAmount = (fullText, matchIndex, rawAmount) => {
  const digits = String(rawAmount || "").replace(/[^\d]/g, "");
  if (!digits) return true;
  const n = Number(digits);
  // Small bare integers near line starts are almost always list numbers.
  if (!Number.isFinite(n) || n > 30) return false;
  const before = fullText.slice(Math.max(0, matchIndex - 12), matchIndex);
  if (/(?:^|[\n\r]| )\d{1,2}[.)]\s*$/.test(before + String(rawAmount).slice(0, 3))) {
    return true;
  }
  // "budget:\n1. Scope\n2. …\n4. Kickoff" — amount is only a list index.
  if (/^\d{1,2}\.?$/.test(String(rawAmount || "").trim())) return true;
  return false;
};

const isYearLikeAmount = (rawAmount) => {
  const digits = String(rawAmount || "").replace(/[^\d]/g, "");
  const n = Number(digits);
  return Number.isFinite(n) && n >= 1900 && n <= 2100 && !String(rawAmount).includes(",");
};

const isPhoneLikeAmount = (fullText, matchIndex, rawAmount) => {
  const raw = String(rawAmount || "");
  // Currency amounts and explicit ranges are never phone numbers.
  if (/(?:[$€£¥₹]|usd|inr|eur|gbp|rs\.?)/i.test(raw)) return false;
  if (/(?:[-–—]|to)\s*(?:[$€£¥₹]|usd|inr|eur|gbp|rs\.?|\d)/i.test(raw)) return false;
  const digits = raw.replace(/\D/g, "");
  if (digits.length >= 10) return true;
  const window = fullText
    .slice(Math.max(0, matchIndex - 20), matchIndex + raw.length + 20)
    .toLowerCase();
  return /\b(?:phone|mobile|whatsapp|call me|contact(?:\s+number)?)\b/.test(window);
};

/**
 * Extract budget only when explicitly and unambiguously mentioned.
 * Preserves currency, amount, range, and frequency when present.
 * Never treats list numbers, years, phones, or employee counts as budgets.
 */
const extractExplicitBudget = (content) => {
  const text = String(content || "");
  if (!text.trim()) return null;

  const budgetWordRe = /\b(?:budget(?:ed|s|ing)?)\b/gi;
  let wordMatch;
  while ((wordMatch = budgetWordRe.exec(text)) !== null) {
    const start = wordMatch.index;
    const window = text.slice(start, start + 120);

    // Currency-first patterns (₹ / $ / € / £ / Rs / INR / US$ …) including full ranges.
    const currencyAmountRe =
      /((?:(?:us\s*)?[$€£¥₹]|rs\.?|inr|usd|eur|gbp)\s*[\d,]+(?:\.\d+)?(?:\s*(?:[-–—]|to)\s*(?:(?:us\s*)?[$€£¥₹]|rs\.?|inr|usd|eur|gbp)?\s*[\d,]+(?:\.\d+)?)?(?:\s*(?:k|m|mn|million|thousand|lakh|lac|crore))?(?:\s*(?:usd|inr|eur|gbp|rs\.?))?)/i;
    // Scaled amounts without currency symbol (12k, 5 lakh)
    const scaledAmountRe =
      /(\d[\d,]*(?:\.\d+)?\s*(?:k|m|mn|million|thousand|lakh|lac|crore)(?:\s*(?:[-–—to]+\s*\d[\d,]*(?:\.\d+)?\s*(?:k|m|mn|million|thousand|lakh|lac|crore)?)?)?(?:\s*(?:usd|inr|eur|gbp|rs\.?))?)/i;
    // Large comma-formatted amounts with commercial frequency nearby
    const largeAmountRe = /(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d{4,}(?:\.\d+)?)/;

    const freqRe =
      /(?:per\s+month|monthly|\/\s*mo(?:nth)?|per\s+project|project[- ]based|one[- ]time|annually|\/\s*year|per\s+year|weekly|\/\s*week)/i;

    let amountMatch =
      window.match(currencyAmountRe) || window.match(scaledAmountRe) || null;
    let fromLarge = false;
    if (!amountMatch) {
      const large = window.match(largeAmountRe);
      if (large && freqRe.test(window)) {
        amountMatch = large;
        fromLarge = true;
      }
    }
    if (!amountMatch) continue;

    const amountIndexInWindow = amountMatch.index || 0;
    // Amount must appear after the budget word (skip "budget" itself).
    if (amountIndexInWindow < wordMatch[0].length) continue;

    const rawAmount = amountMatch[1] || amountMatch[0];
    const absIndex = start + amountIndexInWindow;

    if (isListMarkerAmount(text, absIndex, rawAmount)) continue;
    if (isYearLikeAmount(rawAmount)) continue;
    if (isPhoneLikeAmount(text, absIndex, rawAmount)) continue;
    if (
      fromLarge &&
      !/(?:[$€£¥₹]|rs\.?|inr|usd|eur|gbp|k|m|lakh|lac|crore)/i.test(rawAmount) &&
      !freqRe.test(window)
    ) {
      continue;
    }
    // Reject employee / experience context near the amount.
    const around = text
      .slice(Math.max(0, absIndex - 30), absIndex + String(rawAmount).length + 30)
      .toLowerCase();
    if (
      /\b(?:employees?|headcount|team size|years?(?:\s+of)?\s+experience|yrs?\s+exp)\b/.test(
        around
      )
    ) {
      continue;
    }

    let phrase = asString(rawAmount);
    if (!phrase) continue;
    const afterAmount = window.slice(
      amountIndexInWindow + String(rawAmount).length,
      amountIndexInWindow + String(rawAmount).length + 40
    );
    const freq = afterAmount.match(freqRe);
    if (freq && !freqRe.test(phrase)) {
      const freqText = asString(freq[0]);
      if (freqText) {
        phrase = /\/\s*/.test(freqText)
          ? `${phrase}${freqText.replace(/\s+/g, "")}`
          : `${phrase} ${freqText}`;
      }
    }
    // Prefer currency glued as written when the match already includes it.
    return phrase;
  }
  return null;
};

const pickCompanyObject = (raw, { authorCompanyUrl, authorName } = {}) => {
  const src =
    raw.company && typeof raw.company === "object" && !Array.isArray(raw.company)
      ? raw.company
      : {};
  const website = asString(
    src.website || raw.companyWebsite || raw.companySite || raw.website
  );
  let linkedinUrl = asString(
    src.linkedinUrl ||
      src.url ||
      raw.companyLinkedInUrl ||
      raw.companyUrl ||
      raw.authorCompanyUrl ||
      authorCompanyUrl
  );
  // Never confuse personal /in/ profile with company page.
  if (linkedinUrl && isPersonalLinkedInUrl(linkedinUrl)) {
    linkedinUrl = null;
  } else if (linkedinUrl && !isCompanyLinkedInUrl(linkedinUrl)) {
    // Keep non-LinkedIn company URLs only when clearly company-scoped fields.
    if (!src.linkedinUrl && !raw.companyLinkedInUrl && !raw.companyUrl) {
      // authorCompanyUrl that is not /company/ was already filtered above.
    }
  }
  const industry = asString(src.industry || raw.industry || raw.companyIndustry);
  const employeeSize = asString(
    src.employeeSize ||
      src.staffCount ||
      src.companySize ||
      raw.employeeSize ||
      raw.companySize
  );
  const foundedYear = asString(
    src.foundedYear || src.founded || raw.foundedYear || raw.yearEstablished
  );
  const annualTurnover = asString(
    src.annualTurnover || src.revenue || raw.annualTurnover || raw.revenue
  );
  const description = asString(
    src.description || raw.companyDescription || raw.aboutCompany
  );
  const name = asString(src.name || raw.companyName || authorName);
  const company = {
    website,
    linkedinUrl: linkedinUrl && isCompanyLinkedInUrl(linkedinUrl) ? linkedinUrl : linkedinUrl,
    industry,
    employeeSize,
    foundedYear,
    annualTurnover,
    description,
  };
  // name is not part of Sheets contract; keep object only when contract fields exist.
  const hasAny = Object.values(company).some((v) => v != null);
  if (!hasAny && name && isCompanyLinkedInUrl(authorCompanyUrl)) {
    return {
      website: null,
      linkedinUrl: authorCompanyUrl,
      industry: null,
      employeeSize: null,
      foundedYear: null,
      annualTurnover: null,
      description: null,
    };
  }
  return hasAny ? company : null;
};

const pickContactObject = (raw) => {
  const src =
    raw.contact && typeof raw.contact === "object" && !Array.isArray(raw.contact)
      ? raw.contact
      : {};
  // Only explicit business/work email fields — never invent or mark verified.
  const workEmail = asString(
    src.workEmail ||
      src.businessEmail ||
      src.companyEmail ||
      raw.workEmail ||
      raw.businessEmail ||
      raw.companyEmail
  );
  // Only explicit professional/business phone fields.
  const phone = asString(
    src.phone ||
      src.workPhone ||
      src.businessPhone ||
      raw.workPhone ||
      raw.businessPhone ||
      raw.companyPhone
  );
  if (!workEmail && !phone) return null;
  return { workEmail, phone };
};

const normalizeLeadItem = (raw, context = {}) => {
  const provider = context.provider || "opsai_native";
  const queries = context.queries || [];
  const collectedAt = context.collectedAt || new Date().toISOString();
  const content = asString(raw.content || raw.text || raw.postContent);
  const matchedKeywords =
    Array.isArray(raw.matchedKeywords) && raw.matchedKeywords.length
      ? raw.matchedKeywords.map(String)
      : matchKeywordsInText(content || "", queries);
  const matchedPhrasesRaw =
    Array.isArray(raw.matchedPhrases) && raw.matchedPhrases.length
      ? raw.matchedPhrases
      : matchMasterPhrases(content || "", {
          categoryIds: context.categoryIds,
          phrases: matchedKeywords,
        });
  const phraseDedupe = dedupeMatchedPhrasesForOutput(matchedPhrasesRaw);
  const matchedPhrases = phraseDedupe.matchedPhrases;
  const matchedPhrasesEvidence =
    Array.isArray(raw.matchedPhrasesEvidence) && raw.matchedPhrasesEvidence.length
      ? raw.matchedPhrasesEvidence
      : phraseDedupe.matchedPhrasesEvidence;
  const matchedCategoryIds = resolveMatchedCategoryIds(
    content || "",
    matchedKeywords,
    {
      preferredCategoryIds: context.categoryIds,
      existingIds:
        Array.isArray(raw.matchedCategoryIds) && raw.matchedCategoryIds.length
          ? raw.matchedCategoryIds
          : null,
    }
  );
  const matchedCategories = matchedCategoryIds
    .map((id) => CATEGORY_BY_ID[id]?.label || id)
    .filter(Boolean);
  const matchedIntentIds = Array.isArray(raw.matchedIntentIds)
    ? raw.matchedIntentIds.map(String)
    : [];
  const executionDate =
    asString(raw.executionDate) ||
    asString(context.executionDate) ||
    null;

  const authorObj =
    raw.author && typeof raw.author === "object" ? raw.author : null;
  const profileUrl = asString(
    authorObj?.profileUrl || authorObj?.url || raw.authorProfileUrl
  );
  const headline = asString(
    authorObj?.headline ||
      authorObj?.title ||
      authorObj?.occupation ||
      authorObj?.position ||
      raw.authorHeadline ||
      raw.authorTitle
  );
  let companyName = asString(
    authorObj?.company ||
      authorObj?.companyName ||
      raw.authorCompany ||
      extractCompanyFromHeadline(headline)
  );
  // Company-page authors: author name is the organisation.
  if (!companyName && isCompanyLinkedInUrl(profileUrl)) {
    companyName = asString(authorObj?.name || raw.authorName || raw.authorFullName);
  }

  const author = authorObj
    ? {
        name: asString(
          authorObj.name || raw.authorName || raw.authorFullName
        ),
        headline,
        profileUrl,
        company: companyName,
        location: normalizeLocationValue(
          authorObj.location ||
            authorObj.geo ||
            authorObj.geoLocation ||
            raw.authorLocation ||
            raw.location
        ),
      }
    : null;

  const engagement = {
    likes: asNumber(raw.engagement?.likes ?? raw.likes ?? raw.numLikes),
    comments: asNumber(
      raw.engagement?.comments ?? raw.comments ?? raw.numComments
    ),
    reposts: asNumber(
      raw.engagement?.reposts ?? raw.reposts ?? raw.numShares
    ),
  };

  const hasEngagement = Object.values(engagement).some((v) => v != null);

  const publishedAt = asString(
    raw.publishedAt || raw.postedAtISO || raw.publishedAtISO || raw.postedAt || raw.date
  );
  let contentKind = asString(raw.contentKind);
  if (!contentKind) {
    if (content) contentKind = "full";
    else contentKind = "missing";
  }

  let company = pickCompanyObject(raw, {
    authorCompanyUrl: isCompanyLinkedInUrl(profileUrl) ? profileUrl : null,
    authorName: companyName,
  });
  let contact = pickContactObject(raw);

  // M13.2.12 — Stage 1 native post extraction for empty fields only (no invent).
  if (content) {
    if (!contact?.workEmail) {
      const emails = extractBusinessEmails(content);
      if (emails[0]?.email) {
        contact = {
          ...(contact || {}),
          workEmail: emails[0].email,
          workEmailRole: emails[0].role,
          workEmailProvenance: "post_content",
        };
      }
    }
    if (!contact?.phone) {
      const phones = extractBusinessPhones(content);
      if (phones[0]?.phone) {
        contact = {
          ...(contact || {}),
          phone: phones[0].phone,
          phoneProvenance: "post_content",
        };
      }
    }
    if (!company?.website) {
      const sites = extractCompanyWebsites(content, {
        companyHint: companyName || author?.name,
      });
      const best = sites.find((s) => s.confidence !== "low") || sites[0];
      if (best?.website) {
        company = {
          ...(company || {
            linkedinUrl: null,
            industry: null,
            employeeSize: null,
            foundedYear: null,
            annualTurnover: null,
            description: null,
          }),
          website: best.website,
        };
      }
    }
  }

  const budget =
    asString(raw.requirement?.budget) ||
    asString(raw.budget) ||
    extractExplicitBudget(content);
  const requirement = budget ? { budget } : null;

  return {
    sourcePostId: asString(raw.sourcePostId || raw.urn || raw.id),
    sourcePostUrl: asString(raw.sourcePostUrl || raw.url || raw.postUrl),
    sourcePlatform: SOURCE_PLATFORM,
    content,
    contentKind,
    publishedAt,
    publishedAtVerified:
      publishedAt == null
        ? false
        : raw.publishedAtVerified === true
          ? true
          : false,
    matchedKeywords,
    matchedPhrases,
    matchedPhrasesEvidence,
    matchedCategoryIds,
    matchedCategories,
    matchedIntentIds,
    author: author && (author.name || author.profileUrl) ? author : null,
    company,
    contact,
    requirement,
    engagement: hasEngagement ? engagement : null,
    dataProvider: provider,
    collectedAt,
    executionDate,
    leadId: asString(raw.leadId) || null,
    serialNo:
      raw.serialNo != null && Number.isFinite(Number(raw.serialNo))
        ? Number(raw.serialNo)
        : null,
    candidateOpportunity:
      raw.candidateOpportunity === false ? false : true,
    // Preserve discovery qualification; default false when unset.
    qualifiedLead: raw.qualifiedLead === true,
    reviewFlag: asString(raw.reviewFlag) || null,
    // M13.2.11 observation fields (additive; do not affect eligibility).
    relevanceStatus: asString(raw.relevanceStatus) || null,
    relevanceReason: asString(raw.relevanceReason) || null,
    buyerIntentEvidence: Array.isArray(raw.buyerIntentEvidence)
      ? raw.buyerIntentEvidence
      : [],
    reviewRequired: raw.reviewRequired === true,
    requirementFingerprint: asString(raw.requirementFingerprint) || null,
    duplicateRequirementSuspect: raw.duplicateRequirementSuspect === true,
    identicalContentRepostSuspect: raw.identicalContentRepostSuspect === true,
    geography:
      raw.geography && typeof raw.geography === "object" ? raw.geography : null,
    relevanceObservation:
      raw.relevanceObservation && typeof raw.relevanceObservation === "object"
        ? raw.relevanceObservation
        : null,
    sourceAdapter: asString(raw._sourceAdapter) || null,
    _meta: {
      provider: "linkedin_lead_discovery",
      dataProvider: provider,
      resource: context.resource || "lead",
      operation: context.operation || null,
      fixture: Boolean(raw._fixture || context.fixture),
      contentKind,
      publishedAtVerified:
        publishedAt == null ? false : raw.publishedAtVerified === true,
      sourceAdapter: asString(raw._sourceAdapter) || null,
      sourcePlatform: SOURCE_PLATFORM,
      executionDate,
      relevanceObservationMode:
        raw.relevanceObservation?.mode ||
        (raw.relevanceStatus ? "observation" : null),
    },
  };
};

const normalizeLeadItems = (rows, context = {}) =>
  (Array.isArray(rows) ? rows : []).map((row) => normalizeLeadItem(row, context));

module.exports = {
  normalizeLeadItem,
  normalizeLeadItems,
  extractExplicitBudget,
  pickCompanyObject,
  pickContactObject,
  extractCompanyFromHeadline,
  isCompanyLinkedInUrl,
  isPersonalLinkedInUrl,
  normalizeLocationValue,
};
