/**
 * M13.2.11 — Observation-mode relevance classification (additive only).
 *
 * Does NOT change discovery eligibility, ordering, or output counts.
 * Attaches relevanceStatus / relevanceReason / buyerIntentEvidence / reviewRequired
 * for review dashboards and spreadsheet mapping. No new exclusions.
 */

const { scoreBuyerRelevance } = require("./buyerRelevance");
const {
  computeRequirementFingerprint,
} = require("../leadRegistry/identity");

const GEO_RESTRICT_RE = [
  /\b(?:only (?:in|for)|must be (?:based|located) in|candidates? (?:from|in)|local to)\b.{0,40}\b(?:india|usa|uk|uae|dubai|singapore|canada|australia|europe|us only|uk only)\b/i,
  /\b(?:remote (?:from|in)|on[- ]site (?:in|only))\b.{0,30}\b(?:india|usa|uk|uae|dubai)\b/i,
];

const PAID_LEAD_INTERMEDIARY_RE = [
  /\b(?:buy(?:ing)? leads?|sell(?:ing)? leads?|lead (?:list|database|generation service) for sale|purchase leads?)\b/i,
  /\b(?:guaranteed leads?|hot leads? for sale|leads? marketplace)\b/i,
];

const TENDER_RFP_RE =
  /\b(?:rfp|rfq|request for (?:proposal|quote)|tender|eoi|expression of interest)\b/i;

const INDIRECT_ON_BEHALF_RE =
  /\b(?:on behalf of|for (?:our|a) client|client (?:is )?(?:looking|seeking|needs?)|our client needs?)\b/i;

const countHits = (patterns, text) => {
  let n = 0;
  for (const re of patterns) {
    if (re.test(text)) n += 1;
  }
  return n;
};

/**
 * Map internal buyer-relevance classification → business observation labels.
 * Observation only — never used for filtering here.
 */
const buildRelevanceObservation = (row, scoredInput = null) => {
  const scored =
    scoredInput ||
    scoreBuyerRelevance(row, {
      categoryIds: Array.isArray(row?.matchedCategoryIds)
        ? row.matchedCategoryIds
        : undefined,
    });
  const content = String(row?.content || row?.text || "");
  const geoHits = countHits(GEO_RESTRICT_RE, content);
  const paidLeadHits = countHits(PAID_LEAD_INTERMEDIARY_RE, content);
  const tender = TENDER_RFP_RE.test(content);
  const onBehalf = INDIRECT_ON_BEHALF_RE.test(content);
  const signals = scored.signals || {};

  const evidence = [];
  if (signals.directBuyer > 0) evidence.push("direct_buyer_language");
  if (signals.indirectBuyer > 0) evidence.push("indirect_buyer_language");
  if (signals.partnership > 0) evidence.push("partnership_language");
  if (signals.genuineOutsource) evidence.push("outsourcing_or_whitelabel");
  if (tender) evidence.push("rfp_or_tender");
  if (onBehalf) evidence.push("posted_on_behalf_of_client");
  if (Array.isArray(scored.matchedIntentIds) && scored.matchedIntentIds.length) {
    evidence.push(`intent:${scored.matchedIntentIds.slice(0, 3).join(",")}`);
  }
  if (signals.sellerPromo > 0) evidence.push("seller_promo_signals");
  if (signals.recruitment > 0) evidence.push("recruitment_signals");
  if (signals.quotedBuyer > 0) evidence.push("quoted_reshared_buyer_ask");
  if (geoHits > 0) evidence.push("geographic_restriction");
  if (paidLeadHits > 0) evidence.push("paid_lead_intermediary");

  let relevanceStatus = "irrelevant";
  let relevanceReason = scored.classification || "unclassified";
  let reviewRequired = false;

  if (
    scored.classification === "direct_buyer" ||
    scored.classification === "partnership"
  ) {
    relevanceStatus = "genuine";
    relevanceReason =
      scored.classification === "partnership"
        ? "Agency partnership / white-label / referral demand"
        : tender
          ? "Direct buyer language with RFP/tender signals"
          : onBehalf
            ? "Direct requirement posted on behalf of another business"
            : "Direct buyer / outsourcing requirement language";
    reviewRequired = geoHits > 0 || paidLeadHits > 0;
  } else if (scored.classification === "potential_buyer") {
    relevanceStatus = "potential";
    relevanceReason =
      "Borderline or indirect buyer intent — retain for sales review";
    reviewRequired = true;
  } else if (scored.classification === "seller_promo") {
    relevanceStatus = "irrelevant";
    relevanceReason = "Seller / agency self-promotion language";
  } else if (scored.classification === "recruitment") {
    relevanceStatus = "irrelevant";
    relevanceReason = "In-house hiring / job posting signals";
  } else if (scored.classification === "informational") {
    relevanceStatus = "irrelevant";
    relevanceReason = "Commentary, tips, or networking without procurement intent";
  } else {
    relevanceStatus = "irrelevant";
    relevanceReason = "No clear buyer-intent evidence";
  }

  // Observation safety: geo / paid-lead never auto-reject — flag for review.
  if (geoHits > 0 && relevanceStatus !== "irrelevant") {
    relevanceReason = `${relevanceReason}; geographic restriction flagged for review`;
    reviewRequired = true;
  }
  if (paidLeadHits > 0) {
    reviewRequired = true;
    if (relevanceStatus === "irrelevant") {
      relevanceReason =
        "Paid-lead intermediary language — flag for review (not auto-excluded by observation)";
    } else {
      relevanceReason = `${relevanceReason}; paid-lead intermediary flagged for review`;
    }
  }

  return {
    relevanceStatus,
    relevanceReason,
    buyerIntentEvidence: evidence,
    reviewRequired: Boolean(reviewRequired),
    relevanceObservation: {
      mode: "observation",
      internalClassification: scored.classification,
      buyerScore: scored.buyerScore,
      sellerScore: scored.sellerScore,
      netScore: scored.netScore,
      doesNotAffectEligibility: true,
    },
  };
};

/**
 * Annotate rows with observation fields. Preserves order and membership.
 */
const annotateRelevanceObservation = (rows) => {
  const list = Array.isArray(rows) ? rows : [];
  return list.map((row) => {
    const prior =
      row && typeof row === "object" && row._relevance
        ? {
            classification: row._relevance.classification,
            buyerScore: row._relevance.buyerScore,
            sellerScore: row._relevance.sellerScore,
            netScore: row._relevance.netScore,
            matchedIntentIds: row.matchedIntentIds || [],
            signals: row._relevance.signals || {},
          }
        : null;
    const obs = buildRelevanceObservation(row, prior);
    return {
      ...row,
      ...obs,
      requirementFingerprint:
        row.requirementFingerprint || computeRequirementFingerprint(row),
    };
  });
};

const { sliceUtf16Safe } = require("../../utils/mysqlJsonSafe");

const normalizeContentKey = (row) =>
  sliceUtf16Safe(
    String(row?.content || row?.text || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " "),
    2000
  );

/**
 * Within a batch, flag later rows that share author + requirement fingerprint
 * but different post identity (observation only — does not drop rows).
 * M13.2.12: also flag exact normalized content matches across different authors
 * as suspected reposts (still observation-only).
 */
const annotateDuplicateRequirementSuspects = (rows) => {
  const list = Array.isArray(rows) ? rows : [];
  const seenAuthorFp = new Map();
  const seenContent = new Map();
  return list.map((row) => {
    const fp =
      row.requirementFingerprint || computeRequirementFingerprint(row);
    const authorUrl = String(row?.author?.profileUrl || "")
      .trim()
      .toLowerCase()
      .replace(/\/$/, "");
    const authorName = String(row?.author?.name || "")
      .trim()
      .toLowerCase();
    const authorKey = authorUrl || (authorName ? `name:${authorName}` : "");
    const key = authorKey && fp ? `${authorKey}::${fp}` : null;
    const contentKey = normalizeContentKey(row);

    let duplicateRequirementSuspect = false;
    let identicalContentRepostSuspect = false;
    let reviewFlag = row.reviewFlag || null;
    let relevanceReason = row.relevanceReason || null;
    let reviewRequired = row.reviewRequired === true;

    if (key && seenAuthorFp.has(key)) {
      duplicateRequirementSuspect = true;
      reviewRequired = true;
      reviewFlag = reviewFlag || "duplicate_requirement_suspect";
      relevanceReason = relevanceReason
        ? `${relevanceReason}; duplicate requirement suspect (same author + content fingerprint)`
        : "Duplicate requirement suspect (same author + content fingerprint)";
    } else if (key) {
      seenAuthorFp.set(key, true);
    }

    if (contentKey && contentKey.length >= 40) {
      const prior = seenContent.get(contentKey);
      if (prior) {
        if (prior.authorKey && authorKey && prior.authorKey === authorKey) {
          // Same author + identical normalized content, different post URLs
          // (One Lead Per Post keeps both; flag for review — M13.2.14A).
          duplicateRequirementSuspect = true;
          reviewRequired = true;
          reviewFlag = reviewFlag || "duplicate_requirement_suspect";
          relevanceReason = relevanceReason
            ? `${relevanceReason}; duplicate requirement suspect (same author + identical content)`
            : "Duplicate requirement suspect (same author + identical content)";
        } else if (prior.authorKey && prior.authorKey !== authorKey) {
          identicalContentRepostSuspect = true;
          reviewRequired = true;
          reviewFlag = reviewFlag || "identical_content_repost_suspect";
          relevanceReason = relevanceReason
            ? `${relevanceReason}; identical content across different authors (suspected repost)`
            : "Identical content across different authors (suspected repost)";
        }
      } else {
        seenContent.set(contentKey, { authorKey });
      }
    }

    return {
      ...row,
      requirementFingerprint: fp,
      duplicateRequirementSuspect,
      identicalContentRepostSuspect,
      reviewRequired,
      ...(reviewFlag ? { reviewFlag } : {}),
      ...(relevanceReason ? { relevanceReason } : {}),
    };
  });
};

module.exports = {
  buildRelevanceObservation,
  annotateRelevanceObservation,
  annotateDuplicateRequirementSuspects,
  GEO_RESTRICT_RE,
  PAID_LEAD_INTERMEDIARY_RE,
};
