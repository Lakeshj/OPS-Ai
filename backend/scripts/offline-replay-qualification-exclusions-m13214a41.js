/**
 * M13.2.14A.4.1 — Offline classifier + exclusion replay (no Apify, no DB writes).
 *
 * Uses representative Sheet14/15-style content paraphrases supplied in the milestone.
 * Replace FIXTURES[].content with exact exported post text when available for PASS certainty.
 *
 *   node scripts/offline-replay-qualification-exclusions-m13214a41.js
 */

const {
  scoreBuyerRelevance,
  isQualifiedLead,
} = require("../services/linkedinLeadDiscovery/buyerRelevance");
const {
  applyExcludeKeywords,
  matchesKeyword,
  normalizeText,
} = require("../services/linkedinLeadDiscovery/excludeKeywords");

/** User-supplied exclusion list (do not auto-modify saved workflow config). */
const USER_EXCLUSIONS = [
  "Partnership",
  "is hiring",
  "we're hiring",
  "we’re hiring",
  "we are hiring",
  "i am hiring",
  "[hiring]",
  "immediate joiners",
  "send your cv",
  "send your resume",
  "job opportunity",
  "notice period",
  "i offer",
  "i specialize in",
  "i help businesses",
  "i provide professional",
  "taking on freelance",
  "available for freelance",
  "free consultation",
  "free audit",
  "congratulations",
  "work anniversary",
  "job opening",
  "vacancy",
  "vacancies",
  "walk-in interview",
  "job alert",
  "open position",
  "we are recruiting",
  "urgent opening",
  "Submit your resume",
  "Submit your CV",
  "Job vacancy",
  "Full-time position",
  "Internship opportunity",
  "Looking for digital marketing job",
  "Looking for a digital marketing intern",
  "Looking for a digital marketing executive",
  "Looking for a digital marketing coordinator",
  "Looking for a digital marketing specialist",
  "Looking for a digital marketing supervisor",
  "Available for freelance projects",
  "Open for freelance projects",
  "Taking on freelance projects",
  "Services offered",
  "Free SEO audit",
];

/**
 * Representative fixtures. Labels match user-reported Sheet14/15 observations.
 * Content is paraphrased to the patterns described; exact production text = NOT VERIFIED until pasted.
 */
const FIXTURES = [
  {
    id: "global_rise_agency",
    label: "Global Rise Agency service promotion",
    observedQualifiedLead: true,
    content:
      "Global Rise Agency — we help businesses grow with end-to-end digital marketing. Our agency delivers SEO, ads and content. Book a free consultation today and work with us.",
    author: { name: "Global Rise Agency", headline: "Digital Marketing Agency" },
  },
  {
    id: "au_dm_coordinator",
    label: "Australian Digital Marketing Coordinator recruitment",
    observedQualifiedLead: true,
    content:
      "We are hiring a Digital Marketing Coordinator to join our Sydney team. Looking for a digital marketing coordinator with 3+ years experience. Full-time position. Submit your CV / send your resume.",
    author: { name: "AU Brand Co", headline: "People & Culture" },
  },
  {
    id: "fractional_cmo",
    label: "Fractional CMO execution-support promotion",
    observedQualifiedLead: true,
    content:
      "I'm a Fractional CMO available for new projects. I specialize in go-to-market execution support for SaaS brands. Open for freelance projects — DM me if you need a growth partner for your brand.",
    author: { name: "Alex CMO", headline: "Fractional CMO" },
  },
  {
    id: "dm_virtual_assistant",
    label: "Digital Marketing Virtual Assistant service promotion",
    observedQualifiedLead: true,
    content:
      "Digital Marketing Virtual Assistant services offered. I provide professional social media management and ads support. Available for freelance projects. Taking on freelance work this month.",
    author: { name: "VA Pro", headline: "Virtual Assistant" },
  },
  {
    id: "freelancer_network",
    label: "Freelancer networking advertisement",
    observedQualifiedLead: true,
    content:
      "Happy to connect with agency owners! Open to networking and collaboration. Fellow marketers — let's network and collaborate on future opportunities.",
    author: { name: "Freelance Marketer", headline: "Freelancer" },
  },
  {
    id: "hypothetical_buyer",
    label: "Hypothetical marketing buyer (control — should qualify)",
    observedQualifiedLead: true,
    content:
      "Looking for a digital marketing agency to handle our SEO and paid ads for the next 12 months. Please recommend a partner. Budget approved.",
    author: { name: "Ops Lead", headline: "Head of Growth, RetailCo" },
  },
  {
    id: "ema_noise",
    label: "European Medicines Agency clinical update (irrelevant retrieval)",
    observedQualifiedLead: false,
    content:
      "European Medicines Agency publishes an update on clinical trial information. The Agency board met to review procedures.",
    author: { name: "EMA Comms", headline: "European Medicines Agency" },
  },
  {
    id: "agency_on_board_buyer",
    label: "Genuine Agency on board buyer (must not be excluded by Partnership alone)",
    observedQualifiedLead: true,
    content:
      "Agency on board needed for our Q1 campaign. Looking for a digital marketing agency with ecommerce experience in India.",
    author: { name: "Founder", headline: "D2C Brand" },
  },
];

const hitExclusion = (row, list) => {
  const hay = normalizeText(
    [
      row.content,
      row.author?.name,
      row.author?.headline,
      row.author?.company,
    ]
      .filter(Boolean)
      .join(" ")
  );
  const hits = [];
  for (const kw of list) {
    if (matchesKeyword(hay, kw, "phrase")) hits.push(kw);
  }
  return hits;
};

const classifyDetail = (row) => {
  const scored = scoreBuyerRelevance(row, {
    categoryIds: ["digital_marketing"],
  });
  return {
    classification: scored.classification,
    qualifiedLead: isQualifiedLead(scored),
    buyerScore: scored.buyerScore,
    sellerScore: scored.sellerScore,
    netScore: scored.netScore,
    signals: scored.signals,
    matchedIntentIds: scored.matchedIntentIds,
  };
};

const results = FIXTURES.map((fx) => {
  const scored = classifyDetail(fx);
  const exclHits = hitExclusion(fx, USER_EXCLUSIONS);
  const applied = applyExcludeKeywords(
    [{ json: { content: fx.content, author: fx.author } }],
    { excludeKeywords: USER_EXCLUSIONS, excludeMatchMode: "phrase" }
  );
  return {
    id: fx.id,
    label: fx.label,
    contentEvidence: "paraphrase_not_production_verbatim",
    observedQualifiedLeadOnSheet: fx.observedQualifiedLead,
    replay: scored,
    falsePositiveIf:
      fx.observedQualifiedLead === true &&
      ["seller_promo", "recruitment", "informational", "irrelevant"].includes(
        scored.classification
      ) === false &&
      scored.qualifiedLead === true &&
      fx.id !== "hypothetical_buyer" &&
      fx.id !== "agency_on_board_buyer",
    exclusionHitsPhraseMode: exclHits,
    wouldExcludeWithUserList: applied.excludedCount === 1,
    responsibleRuleHint: (() => {
      if (scored.classification === "direct_buyer") {
        return "DIRECT_BUYER_RE matched → isQualifiedLead=true";
      }
      if (scored.classification === "seller_promo") {
        return "SELLER_PROMO_RE / clientAcquisitionSeller → qualifiedLead=false (sheet true would be regression or different text)";
      }
      if (scored.classification === "recruitment") {
        return "RECRUITMENT_RE → qualifiedLead=false";
      }
      if (scored.classification === "informational") {
        return "NETWORKING_ONLY_RE / commentary → qualifiedLead=false";
      }
      return `classification=${scored.classification}`;
    })(),
  };
});

const exclusionCoverage = {
  recruitmentFixturesRemoved: results.filter(
    (r) =>
      (r.id === "au_dm_coordinator" || r.id.includes("recruit")) &&
      r.wouldExcludeWithUserList
  ).map((r) => r.id),
  sellerFixturesRemoved: results
    .filter(
      (r) =>
        [
          "global_rise_agency",
          "fractional_cmo",
          "dm_virtual_assistant",
        ].includes(r.id) && r.wouldExcludeWithUserList
    )
    .map((r) => r.id),
  genuineAtRisk: results
    .filter(
      (r) =>
        (r.id === "hypothetical_buyer" || r.id === "agency_on_board_buyer") &&
        r.wouldExcludeWithUserList
    )
    .map((r) => ({ id: r.id, hits: r.exclusionHitsPhraseMode })),
  redundantPairs: [
    {
      note: "Unicode apostrophe variants",
      a: "we're hiring",
      b: "we’re hiring",
      bothPresent: true,
    },
    {
      note: "CV casing duplicates",
      a: "send your cv",
      b: "Submit your CV",
      bothPresent: true,
    },
    {
      note: "Freelance variants overlap",
      examples: [
        "available for freelance",
        "Available for freelance projects",
        "Taking on freelance projects",
        "taking on freelance",
      ],
    },
  ],
  broadRisk: [
    {
      keyword: "Partnership",
      risk: "May remove genuine partnership / co-marketing buyer asks that still express agency demand",
      falseNegativeOnControl: results.find((r) => r.id === "agency_on_board_buyer")
        ?.exclusionHitsPhraseMode.includes("Partnership"),
    },
  ],
  unicodeNote:
    "excludeKeywords.normalizeText strips punctuation via Unicode-aware class; curly vs straight apostrophe in we're/we’re both normalize — dual entries are redundant but harmless.",
};

console.log(
  JSON.stringify(
    {
      status: "OK",
      mode: "offline_paraphrase_replay",
      caution:
        "PASS on exact rule attribution requires verbatim Sheet14/15 post bodies. Paraphrases show which rules fire for the described patterns.",
      qualificationReplay: results,
      exclusionAudit: exclusionCoverage,
      recommendedExclusionHygiene: [
        "Keep recruitment phrases (coordinator/intern/executive/specialist) — they catch AU coordinator sample",
        "Keep seller phrases (i specialize in, free consultation, available for freelance*)",
        "Review Partnership — broad; prefer 'looking for partnership' only if false negatives appear",
        "Do not add bare 'agency'",
        "Do not auto-delete user's list — optional dedupe of we're hiring variants",
      ],
    },
    null,
    2
  )
);
