/**
 * Deterministic buyer-relevance filtering for LinkedIn Lead Discovery (M10.3.11).
 * Demand vs supply: prefer posts expressing service requirements; exclude seller promotions.
 * No AI calls. Thresholds differ for sortBy=recent vs sortBy=relevant.
 */

const { INTENT_VARIATIONS, SERVICE_CATEGORIES } = require("./keywordLibrary");

const BUYER_OPS = new Set([
  "discover_by_category",
  "discover_by_custom_keywords",
]);

const DIRECT_BUYER_RE = [
  /\b(?:looking for|needs?|needing|seeking|require(?:d|s|ments?)?|wants?|wanting|hiring)\b.{0,100}\b(?:agency|freelancer|consultant|partner|vendor|provider|expert|specialist|team|services?)\b/i,
  /\b(?:agency|freelancer|consultant|partner)\b.{0,40}\b(?:required|needed|wanted)\b/i,
  /\b(?:rfp|request for proposal|request for quote|rfq)\b/i,
  /\b(?:outsource|outsourcing)\b.{0,60}\b(?:agency|marketing|seo|ads|content|design|development|services?)\b/i,
  /\b(?:suggest|recommend|recommendations?)\b.{0,80}\b(?:agency|freelancer|consultant|partner|vendor)\b/i,
  /\bwho (?:can|should) (?:i|we) (?:hire|use|engage|contact)\b/i,
  /\b(?:any recommendations?|please recommend|dm me recommendations?)\b/i,
];

const INDIRECT_BUYER_RE = [
  /\b(?:struggling with|challenge(?:s)? with|help with|support (?:for|with)|stuck with)\b.{0,80}\b(?:seo|marketing|ads?|leads?|branding|website|content|social media|ppc|google ads|linkedin)\b/i,
  /\b(?:grow(?:ing)?|improve|increase|boost)\b.{0,40}\b(?:leads?|traffic|rankings?|visibility|pipeline|sales)\b/i,
  /\b(?:in[- ]house (?:team )?is (?:stretched|overwhelmed|limited)|don'?t have (?:an? )?(?:in[- ]house|internal))\b/i,
  /\b(?:external (?:agency|partner|help)|third[- ]party (?:agency|support))\b/i,
  /\b(?:budget (?:approved|available)|ready to (?:hire|engage|outsource))\b/i,
  /\b(?:open to (?:agencies|freelancers|partners)|evaluating (?:agencies|vendors|partners))\b/i,
];

const PARTNERSHIP_RE = [
  /\b(?:looking for|seeking|need)\b.{0,60}\b(?:partnership|partner(?:ship)?|co[- ]?market(?:ing)?|white[- ]?label|referral partner)\b/i,
  /\b(?:white[- ]?label|referral)\b.{0,40}\b(?:partner|agency|opportunity)\b/i,
];

const SELLER_PROMO_RE = [
  /\bwe (?:provide|offer|deliver|specialize in|specialise in|help businesses|help brands)\b/i,
  /\bour (?:agency|team|experts?|services?|solutions?|portfolio|case stud(?:y|ies))\b/i,
  /\b(?:book (?:a |your )?(?:free )?consult(?:ation)?|free consultation|schedule a call|book a call)\b/i,
  /\b(?:hire (?:us|our agency)|work with us|partner with us|contact us (?:today|now|for))\b/i,
  /\b(?:dm (?:us|me) (?:to|for) (?:get|grow|scale|leads)|link in (?:bio|comments?))\b/i,
  /\b(?:limited time offer|special offer|discount on (?:our|marketing)|get more leads with us)\b/i,
  /\b(?:we help (?:startups|businesses|brands) (?:grow|scale|rank)|our marketing solutions)\b/i,
  /\b(?:case study|success story):\s/i,
  /\b(?:services? we offer|what we offer|our packages?)\b/i,
  // Agency self-promotion / client acquisition (not buyer demand)
  /\b(?:looking for|seeking|want)\b.{0,40}\b(?:new )?(?:clients?|brands?|customers?)\b/i,
  /\b(?:taking on|onboarding) new clients\b/i,
  /\b(?:available for|accepting) (?:new )?(?:projects?|clients?|retainers?)\b/i,
  /\b(?:check out|explore) our (?:services?|offerings?|packages?|portfolio)\b/i,
  /\b(?:let'?s connect).{0,60}\b(?:if you need|for your (?:brand|marketing|growth))\b/i,
  /\bgrowth partner for your (?:brand|business)\b/i,
  // Freelancer / agency selling capacity (do not match buyers seeking freelancers)
  /\b(?:(?:i(?:'| a)m (?:a |an )?)?freelance(?:r)? (?:available|for hire)|open for (?:work|projects?)|available for (?:new )?projects?)\b.{0,80}\b(?:clients?|projects?|brands?)\b/i,
  /\b(?:i(?:'| a)m (?:a |an )?(?:freelancer|consultant|marketer))\b.{0,80}\b(?:looking for|seeking|available)\b/i,
  /\b(?:my (?:agency|services?) (?:can|will)|as an? (?:agency|freelancer) (?:we|i) (?:offer|provide|help))\b/i,
  /\b(?:drop (?:a |your )?comment|comment (?:below|yes)|like (?:and|&) (?:share|comment)|tag (?:a|someone)|follow for more)\b/i,
  /\b(?:why (?:choose|businesses choose) (?:us|our))\b/i,
  // M13.2.14A — outsourcing vendors / link-building / FAQ promos / staffing sellers
  /\b(?:outsource (?:your|to us)|outsourcing (?:support|services?|solutions?) (?:for|to) (?:your|businesses|companies|brands))\b/i,
  /\b(?:link[- ]building|guest post(?:ing)?|dofollow|niche edits?)\b.{0,50}\b(?:services?|packages?|available|pricing|order)\b/i,
  /\b(?:available for (?:new )?projects?|open for (?:new )?projects?|taking (?:on )?projects?)\b/i,
  /\b(?:faqs?|frequently asked).{0,40}\b(?:outsourcing|our services?|why (?:us|outsource))\b/i,
  /\b(?:remote staffing|staff augmentation|hire (?:our|dedicated) (?:developers?|team|resources?))\b/i,
  /\b(?:partner marketing|channel partner).{0,60}\b(?:we (?:offer|provide|help)|our (?:platform|solution|program))\b/i,
  /\b(?:digital marketing agency|seo agency|performance agency)\b.{0,80}\b(?:we (?:are|help|offer|provide)|our (?:clients?|team|services?))\b/i,
];

/** Quoted / reshared buyer asks that are not the author's own requirement. */
const QUOTED_BUYER_RE = [
  /\b(?:client|prospect|someone|a founder|an? entrepreneur) (?:asked|said|told me|messaged)\b.{0,80}\b(?:looking for|needs?|seeking)\b/i,
  /\b(?:saw this|sharing this|repost(?:ing)?).{0,40}\b(?:looking for|needs? an? agency)\b/i,
  /[“"]\s*(?:looking for|need(?:s)?|seeking)\b.{0,80}[”"]/i,
];

/** Industry commentary / engagement farming without procurement intent. */
const COMMENTARY_RE = [
  /\b(?:what(?:'| i)s your (?:take|opinion|thoughts?)|thoughts on|agree\?|hot take)\b/i,
  /\b(?:in (?:my|our) experience|from my experience|industry trend)\b/i,
  /\b(?:unpopular opinion|let'?s discuss|curious to (?:know|hear))\b/i,
];

const RECRUITMENT_RE = [
  /\b(?:we'?re hiring|now hiring|job opening|open role|join our team|career(?:s)? (?:page|opportunity)|apply (?:now|today)|full[- ]time (?:role|position)|vacanc(?:y|ies)|job description)\b/i,
  /\bhiring\s+(?:a\s+)?(?:seo|content|marketing|paid ads|social media|digital marketing)\s+(?:manager|specialist|executive|intern|associate|lead)\b/i,
  /\b(?:looking for|seeking)\s+(?:a\s+)?(?:seo|content|marketing|paid ads|social media|digital marketing)\s+(?:manager|specialist|executive|intern|associate)\s+(?:to join|for our (?:in[- ]house|internal|team))\b/i,
  /\b(?:in[- ]house|full[- ]time|permanent)\s+(?:seo|marketing|content|ads)\s+(?:role|position|hire)\b/i,
  // Individual employment / freelance staffing (not agency procurement).
  /\bhiring\b.{0,100}\b(?:content creator|administrative assistant|admin assistant|virtual assistant|\bva\b|graphic designer|video editor|social media manager|community manager)\b/i,
  /\b(?:freelance|part[- ]time|full[- ]time|contract)\b.{0,80}\b(?:employment|employee|staff(?:ing)?|role|position)\b/i,
  /\b(?:send|submit|attach|share).{0,40}\b(?:your )?(?:resume|c\.?v\.?|curriculum vitae)\b/i,
  /\b(?:resume|c\.?v\.?)\b.{0,50}\b(?:required|application|interview|apply|submission)\b/i,
  /\b(?:interview process|job application|apply (?:via|through|with)|we(?:'| a)re (?:hiring|recruiting))\b/i,
];

const INFORMATIONAL_RE = [
  /\b(?:tips? (?:to|for)|how to|ultimate guide|what is|here(?:'| a)re \d+|thread:|carousel:)\b/i,
  /\b(?:lessons? (?:learned|from)|my thoughts on|opinion:)\b/i,
];

/** Soft networking without a commercial requirement — exclude unless buyer language wins. */
const NETWORKING_ONLY_RE = [
  /\b(?:happy to connect|open to (?:connect|networking)|let'?s (?:network|collaborate))\b/i,
  /\b(?:agency owners?|fellow (?:agencies|marketers)).{0,40}\b(?:connect|network|collab)\b/i,
];

const countMatches = (patterns, text) => {
  let n = 0;
  const hits = [];
  for (const re of patterns) {
    if (re.test(text)) {
      n += 1;
      hits.push(re.source.slice(0, 48));
    }
  }
  return { n, hits };
};

const normalizeSortMode = (sortBy) =>
  String(sortBy || "recent").toLowerCase() === "relevant"
    ? "relevant"
    : "recent";

const shouldApplyBuyerFilter = (operation) =>
  BUYER_OPS.has(String(operation || ""));

/**
 * Score a single mapped row. Pure / deterministic.
 */
const scoreBuyerRelevance = (row, { categoryIds } = {}) => {
  const content = String(row?.content || row?.text || "").trim();
  const author = row?.author && typeof row.author === "object" ? row.author : {};
  const authorBlob = [
    author.name,
    author.headline,
    author.company,
    author.profileUrl,
  ]
    .filter(Boolean)
    .join(" ");
  const text = `${content}\n${authorBlob}`.trim();
  const lower = text.toLowerCase();

  const contentOnly = String(content || "");
  const quoted = countMatches(QUOTED_BUYER_RE, contentOnly);
  const commentary = countMatches(COMMENTARY_RE, contentOnly);
  const direct = countMatches(DIRECT_BUYER_RE, text);
  const indirect = countMatches(INDIRECT_BUYER_RE, text);
  const partnership = countMatches(PARTNERSHIP_RE, text);
  const seller = countMatches(SELLER_PROMO_RE, text);
  const recruitment = countMatches(RECRUITMENT_RE, text);
  const informational = countMatches(
    [...INFORMATIONAL_RE, ...COMMENTARY_RE],
    text
  );
  const networking = countMatches(NETWORKING_ONLY_RE, text);

  // Soft category overlap via stems appearing in content (not required).
  let categoryHits = 0;
  const selected =
    Array.isArray(categoryIds) && categoryIds.length
      ? SERVICE_CATEGORIES.filter((c) => categoryIds.includes(c.id))
      : SERVICE_CATEGORIES;
  for (const cat of selected) {
    for (const stem of cat.serviceStems || []) {
      if (stem && lower.includes(String(stem).toLowerCase())) {
        categoryHits += 1;
        break;
      }
    }
  }

  const matchedIntentIds = [];
  for (const intent of INTENT_VARIATIONS) {
    const opener = String(intent.template || "")
      .replace(/\{stem\}/gi, "")
      .trim()
      .toLowerCase();
    const key = opener.split(/\s+/).slice(0, 2).join(" ");
    if (key.length >= 4 && lower.includes(key)) {
      matchedIntentIds.push(intent.id);
    }
  }

  let buyerScore =
    direct.n * 34 +
    indirect.n * 18 +
    partnership.n * 14 +
    categoryHits * 6 +
    matchedIntentIds.length * 4;
  let sellerScore =
    seller.n * 28 +
    informational.n * 8 +
    networking.n * 12 +
    quoted.n * 30 +
    commentary.n * 10;
  if (recruitment.n) sellerScore += 40;
  // Quoted-only posts are not the author's procurement intent.
  if (quoted.n > 0 && direct.n === 0) {
    buyerScore = Math.min(buyerScore, 6);
  }

  // Agency author alone is NOT exclusion — only seller language is.
  // Genuine agencies outsourcing / hiring external vendors stay eligible.
  const authorLooksAgency =
    /\bagency\b|\bmarketing\b|\bconsult(?:ant|ing)\b/i.test(authorBlob);
  const genuineOutsource =
    /\b(?:outsource|outsourcing|white[- ]?label|overflow|capacity)\b/i.test(
      content
    ) &&
    /\b(?:agency|partner|freelancer|vendor|provider)\b/i.test(content);
  if (
    authorLooksAgency &&
    seller.n === 0 &&
    (direct.n + indirect.n > 0 || genuineOutsource)
  ) {
    buyerScore += 8;
  }

  // Client-acquisition sellers often reuse buyer phrasing
  // ("looking for brands that need a digital marketing agency").
  // Do not treat "need … agency … client work" partnerships as client acquisition.
  const seekingExternalVendor =
    /\b(?:looking for|seeking|need|want)\b.{0,60}\b(?:an? )?(?:agency|partner|freelancer|consultant|vendor|provider)\b/i.test(
      contentOnly
    );
  const clientAcquisitionSeller =
    (!seekingExternalVendor &&
      /\b(?:looking for|seeking|want|need)\b.{0,50}\b(?:new )?(?:clients?|brands?|customers?)\b/i.test(
        contentOnly
      )) ||
    /\b(?:taking on|onboarding|available for|accepting)\b.{0,40}\b(?:new )?(?:clients?|projects?)\b/i.test(
      contentOnly
    ) ||
    /\bwe (?:provide|offer|deliver|specialize in|specialise in|help businesses|help brands)\b/i.test(
      contentOnly
    ) ||
    /\bour (?:agency|services?|solutions?|packages?)\b.{0,60}\b(?:offer|help|deliver|provide)\b/i.test(
      contentOnly
    ) ||
    /\b(?:outsource (?:your|to us)|link[- ]building|guest post(?:ing)?|remote staffing|staff augmentation)\b/i.test(
      contentOnly
    );

  // Mixed: strong seller promo without separate buyer ask → exclude.
  // M13.2.14/14A: seller / client-acquisition framing must not win as direct_buyer
  // merely because the same sentence also matches "looking for … agency".
  const hasStrongBuyer =
    (direct.n > 0 || genuineOutsource) &&
    quoted.n === 0 &&
    !(seller.n >= 1 && !genuineOutsource) &&
    !(clientAcquisitionSeller && !genuineOutsource);
  const hasAnyBuyer =
    direct.n > 0 ||
    indirect.n > 0 ||
    partnership.n > 0 ||
    matchedIntentIds.length > 0 ||
    genuineOutsource;
  const clearSellerPromo =
    ((seller.n >= 1 || quoted.n >= 1 || clientAcquisitionSeller) &&
      !hasStrongBuyer &&
      !genuineOutsource) ||
    (clientAcquisitionSeller && seller.n >= 1 && !genuineOutsource);
  // Job posts often contain "hiring … SEO" — treat as recruitment when HR signals dominate.
  // Also catch employment hiring that otherwise matches direct_buyer via hiring+team/services.
  const seekingExternalVendorProcurement =
    /\b(?:looking for an? (?:agency|freelancer|consultant|partner|vendor)|outsource|outsourcing|recommend an? agency|white[- ]?label|hire an? (?:agency|freelancer|consultant))\b/i.test(
      text
    );
  const clearRecruitment =
    recruitment.n > 0 &&
    (seller.n === 0 || recruitment.n >= seller.n) &&
    !seekingExternalVendorProcurement;
  const clearNetworkingOnly =
    networking.n > 0 &&
    !hasStrongBuyer &&
    seller.n === 0 &&
    recruitment.n === 0 &&
    direct.n === 0;
  const clearCommentary =
    commentary.n > 0 &&
    !hasStrongBuyer &&
    seller.n === 0 &&
    partnership.n === 0;

  let classification = "irrelevant";
  if (clearRecruitment) classification = "recruitment";
  else if (clearSellerPromo) classification = "seller_promo";
  else if (clearCommentary || clearNetworkingOnly) classification = "informational";
  else if ((direct.n > 0 || genuineOutsource) && quoted.n === 0)
    classification = "direct_buyer";
  else if (partnership.n > 0 && seller.n === 0) classification = "partnership";
  // Tips/guides with only weak indirect phrasing are not buying opportunities.
  else if (informational.n > 0 && direct.n === 0 && partnership.n === 0)
    classification = "informational";
  else if (indirect.n > 0 && seller.n === 0) classification = "potential_buyer";
  else if (hasAnyBuyer && seller.n === 0 && quoted.n === 0)
    classification = "potential_buyer";
  else classification = "irrelevant";

  // Net score used for relevant-mode sorting (buyer - seller).
  const netScore = buyerScore - sellerScore;

  return {
    classification,
    buyerScore,
    sellerScore,
    netScore,
    matchedIntentIds,
    signals: {
      directBuyer: direct.n,
      indirectBuyer: indirect.n,
      partnership: partnership.n,
      sellerPromo: seller.n,
      recruitment: recruitment.n,
      informational: informational.n,
      networking: networking.n,
      quotedBuyer: quoted.n,
      commentary: commentary.n,
      categoryHits,
      genuineOutsource,
    },
  };
};

/**
 * qualificationMode:
 * - all / all_retrieved: return retrieved posts; classification is metadata only
 * - qualified (default for sortBy=relevant): only clear buyers / partnerships
 * - candidates (broader / sortBy=recent): may keep potential_buyer as candidates
 */
const normalizeQualificationMode = (qualificationMode, sortMode) => {
  const raw = String(qualificationMode || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (
    raw === "all" ||
    raw === "all_posts" ||
    raw === "all_retrieved" ||
    raw === "all_retrieved_posts"
  ) {
    return "all";
  }
  if (raw === "candidates" || raw === "broader" || raw === "candidate") {
    return "candidates";
  }
  if (raw === "qualified" || raw === "buyers" || raw === "strict") {
    return "qualified";
  }
  // Infer from sort mode when unset (legacy behaviour).
  return sortMode === "relevant" ? "qualified" : "candidates";
};

/**
 * Mode thresholds (precision targets are validated via fixtures, not claimed here).
 * recent/candidates: accept borderline demand evidence (still exclude sellers)
 * relevant/qualified: require clearer buying intent
 */
const acceptsClassification = (classification, sortMode, qualificationMode) => {
  if (qualificationMode === "qualified" || sortMode === "relevant") {
    return (
      classification === "direct_buyer" ||
      classification === "partnership" ||
      // potential_buyer only when not weak noise — gated by score below
      classification === "potential_buyer"
    );
  }
  // candidates / recent — moderately strict, still no seller/commentary
  return (
    classification === "direct_buyer" ||
    classification === "potential_buyer" ||
    classification === "partnership"
  );
};

const meetsScoreFloor = (scored, sortMode, qualificationMode) => {
  const mode =
    qualificationMode ||
    (sortMode === "relevant" ? "qualified" : "candidates");
  if (mode === "qualified" || sortMode === "relevant") {
    if (scored.classification === "potential_buyer") {
      return scored.buyerScore >= 28 && scored.netScore >= 18;
    }
    if (scored.classification === "partnership") {
      return scored.buyerScore >= 20 && scored.netScore >= 14;
    }
    return scored.buyerScore >= 30 && scored.netScore >= 20;
  }
  // candidates: allow borderline potential demand, but require real buyer signal
  if (scored.classification === "potential_buyer") {
    return scored.buyerScore >= 18 && scored.netScore >= 10;
  }
  if (scored.classification === "partnership") {
    return scored.buyerScore >= 14 && scored.netScore >= 8;
  }
  return scored.buyerScore >= 20 && scored.netScore >= 10;
};

const isQualifiedLead = (scored) =>
  scored.classification === "direct_buyer" ||
  (scored.classification === "partnership" &&
    scored.buyerScore >= 20 &&
    scored.netScore >= 14);

const publishedMs = (row) => {
  const raw = row?.publishedAt || row?.postedAt || row?.postedAtISO;
  if (!raw) return 0;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : 0;
};

/**
 * Filter + sort rows for buyer discovery. Pure.
 */
const filterBuyerRelevance = (
  rows,
  {
    sortBy = "recent",
    operation,
    categoryIds,
    maxResults,
    qualificationMode,
  } = {}
) => {
  const sortMode = normalizeSortMode(sortBy);
  const qMode = normalizeQualificationMode(qualificationMode, sortMode);
  if (!shouldApplyBuyerFilter(operation)) {
    return {
      rows: Array.isArray(rows) ? rows.slice(0, maxResults || rows.length) : [],
      diagnostics: {
        applied: false,
        reason: "buyer_filter_not_applicable",
        sortMode,
        qualificationMode: qMode,
        rawCount: Array.isArray(rows) ? rows.length : 0,
        acceptedCount: Array.isArray(rows) ? rows.length : 0,
      },
    };
  }

  const raw = Array.isArray(rows) ? rows : [];
  const accepted = [];
  const excluded = {
    seller_promo: 0,
    recruitment: 0,
    informational: 0,
    irrelevant: 0,
    weak_intent: 0,
  };
  let directBuyer = 0;
  let potentialBuyer = 0;
  let partnership = 0;
  let qualifiedCount = 0;

  // All Retrieved Posts: keep posts; attach classification as metadata only.
  // Explicit exclude keywords / date / identity / dedupe / resource limits apply elsewhere.
  if (qMode === "all") {
    for (const row of raw) {
      const scored = scoreBuyerRelevance(row, { categoryIds });
      const qualified = isQualifiedLead(scored);
      if (scored.classification === "direct_buyer") directBuyer += 1;
      else if (scored.classification === "potential_buyer") potentialBuyer += 1;
      else if (scored.classification === "partnership") partnership += 1;
      if (qualified) qualifiedCount += 1;
      accepted.push({
        ...row,
        matchedIntentIds: Array.from(
          new Set([
            ...(Array.isArray(row.matchedIntentIds) ? row.matchedIntentIds : []),
            ...scored.matchedIntentIds,
          ])
        ),
        candidateOpportunity: true,
        qualifiedLead: qualified,
        _relevance: {
          classification: scored.classification,
          buyerScore: scored.buyerScore,
          sellerScore: scored.sellerScore,
          netScore: scored.netScore,
          sortMode,
          qualificationMode: qMode,
          qualifiedLead: qualified,
          signals: scored.signals,
          rejectionSkipped: true,
        },
      });
    }
  } else {
    for (const row of raw) {
      const scored = scoreBuyerRelevance(row, { categoryIds });
      const okClass = acceptsClassification(
        scored.classification,
        sortMode,
        qMode
      );
      const okScore = meetsScoreFloor(scored, sortMode, qMode);
      if (!okClass || !okScore) {
        if (scored.classification === "seller_promo") excluded.seller_promo += 1;
        else if (scored.classification === "recruitment")
          excluded.recruitment += 1;
        else if (scored.classification === "informational")
          excluded.informational += 1;
        else if (!okClass) excluded.irrelevant += 1;
        else excluded.weak_intent += 1;
        continue;
      }
      // Qualified mode drops non-qualified candidates entirely.
      const qualified = isQualifiedLead(scored);
      if (qMode === "qualified" && !qualified) {
        excluded.weak_intent += 1;
        continue;
      }
      if (scored.classification === "direct_buyer") directBuyer += 1;
      else if (scored.classification === "potential_buyer") potentialBuyer += 1;
      else if (scored.classification === "partnership") partnership += 1;
      if (qualified) qualifiedCount += 1;

      accepted.push({
        ...row,
        matchedIntentIds: Array.from(
          new Set([
            ...(Array.isArray(row.matchedIntentIds) ? row.matchedIntentIds : []),
            ...scored.matchedIntentIds,
          ])
        ),
        candidateOpportunity: true,
        qualifiedLead: qualified,
        _relevance: {
          classification: scored.classification,
          buyerScore: scored.buyerScore,
          sellerScore: scored.sellerScore,
          netScore: scored.netScore,
          sortMode,
          qualificationMode: qMode,
          qualifiedLead: qualified,
          signals: scored.signals,
        },
      });
    }
  }

  accepted.sort((a, b) => {
    if (sortMode === "relevant") {
      const scoreDiff =
        (b._relevance?.netScore || 0) - (a._relevance?.netScore || 0);
      if (scoreDiff !== 0) return scoreDiff;
    }
    return publishedMs(b) - publishedMs(a);
  });

  const limit = Math.min(
    Math.max(Number(maxResults) || accepted.length, 0),
    accepted.length
  );
  const limited = accepted.slice(0, limit || accepted.length);

  // M13.2.11 — observation labels only (does not change eligibility / counts).
  const {
    annotateRelevanceObservation,
  } = require("./relevanceObservation");
  const observed = annotateRelevanceObservation(limited);

  return {
    rows: observed,
    diagnostics: {
      applied: qMode !== "all",
      relevanceRejection:
        qMode === "all" ? "disabled_all_retrieved_posts" : "enabled",
      sortMode,
      qualificationMode: qMode,
      rawCount: raw.length,
      acceptedBeforeLimit: accepted.length,
      acceptedCount: observed.length,
      qualifiedLeadCount: Math.min(qualifiedCount, observed.length),
      competitorPromotionsExcluded: excluded.seller_promo,
      recruitmentExcluded: excluded.recruitment,
      informationalExcluded: excluded.informational,
      irrelevantExcluded: excluded.irrelevant + excluded.weak_intent,
      directBuyerOpportunities: directBuyer,
      potentialBuyerOpportunities: potentialBuyer,
      partnershipOpportunities: partnership,
      excluded,
      relevanceObservationMode: "observation",
      relevanceObservationNote:
        "relevanceStatus is additive review metadata and does not filter leads",
    },
  };
};

module.exports = {
  scoreBuyerRelevance,
  filterBuyerRelevance,
  shouldApplyBuyerFilter,
  normalizeSortMode,
  normalizeQualificationMode,
  isQualifiedLead,
  BUYER_OPS,
};
