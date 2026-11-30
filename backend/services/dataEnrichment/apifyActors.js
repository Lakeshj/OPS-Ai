/**
 * Verified Apify Actors for Data Enrichment (M13.2).
 * Profile: scrapeforge/linkedin-all-in-one build 1.0.33 — mode profile-detail confirmed in deployed input schema.
 * Company: andrew_babo/linkedin-company — no cookies; company-posts on scrapeforge is NOT company enrichment.
 */

const PROFILE_ACTOR = Object.freeze({
  id: "kTfhD8wSCMRXlhNmE",
  usernameName: "scrapeforge~linkedin-all-in-one",
  url: "https://apify.com/scrapeforge/linkedin-all-in-one",
  verifiedBuild: "1.0.33",
  verifiedBuildId: "j4fi3333WyBxB1pBq",
  modes: Object.freeze({
    profileDetail: "profile-detail",
  }),
  pricingModel: "PAY_PER_EVENT",
  events: Object.freeze({
    actorStartUsd: 0.00005,
    profileBasicUsd: 0.003,
    profileFullUsd: 0.005,
  }),
  note:
    "profile-detail confirmed in deployed input schema enum. profileDepth basic|full. No LinkedIn cookies.",
});

const COMPANY_ACTOR = Object.freeze({
  id: "Pu0EG3fJcJbulEm7Q",
  usernameName: "andrew_babo~linkedin-company",
  url: "https://apify.com/andrew_babo/linkedin-company",
  verifiedBuild: "0.2.2",
  verifiedBuildId: "2UPnutlupR8Sw0pBC",
  pricingModel: "PAY_PER_EVENT_OR_USAGE",
  /** Store README measured ~$0.29 / 1,000 companies; Actor API omitted pricingInfos — treat as approximate. */
  approxPerCompanyUsd: 0.00029,
  actorStartUsd: 0.00005,
  permissionLevel: "LIMITED_PERMISSIONS",
  noCookies: true,
  note:
    "Public company-page enrichment (no cookies). scrapeforge company-posts is post listing, not firmographics. Actor API did not publish pricingInfos; use maxTotalChargeUsd + shared allowance.",
  implemented: true,
});

module.exports = {
  PROFILE_ACTOR,
  COMPANY_ACTOR,
};
