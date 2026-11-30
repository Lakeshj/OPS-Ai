/**
 * Provider-neutral lead discovery helpers.
 * Reads keyword/buyer/dedupe/Apify client utilities without calling the
 * LinkedIn executor or using LinkedIn credentials.
 */

const keywordLibrary = require("../linkedinLeadDiscovery/keywordLibrary");
const { buildSearchQueries, matchKeywordsInText, matchCategoriesForKeywords } =
  require("../linkedinLeadDiscovery/keywordEngine");
const { applyExcludeKeywords } = require("../linkedinLeadDiscovery/excludeKeywords");
const {
  filterBuyerRelevance,
  shouldApplyBuyerFilter,
} = require("../linkedinLeadDiscovery/buyerRelevance");
const { dedupeRows } = require("../linkedinLeadDiscovery/nativeCollection/dedupe");
const {
  chunkQueries,
  runBatches,
} = require("../linkedinLeadDiscovery/nativeCollection/queryBatcher");
const {
  extractToken,
  createApifyClient,
} = require("../linkedinLeadDiscovery/apify/client");
const {
  fetchUsageStatus,
  assertBillingModeAllowed,
  clearUsageCache,
} = require("../linkedinLeadDiscovery/apify/usage");

const PUBLICATION_MS = Object.freeze({
  "past-day": 24 * 60 * 60 * 1000,
  "past-week": 7 * 24 * 60 * 60 * 1000,
  "past-month": 30 * 24 * 60 * 60 * 1000,
});

const filterByPublicationPeriod = (rows, period) => {
  const key = String(period || "any").toLowerCase();
  const windowMs = PUBLICATION_MS[key];
  if (!windowMs || !Array.isArray(rows)) return rows || [];
  const cutoff = Date.now() - windowMs;
  return rows.filter((row) => {
    const raw = row?.publishedAt || row?.postedAtISO || row?.timestamp || row?.date;
    const t = Date.parse(raw || "");
    if (!Number.isFinite(t)) return true;
    return t >= cutoff;
  });
};

module.exports = {
  keywordLibrary,
  getPublicLibrary: keywordLibrary.getPublicLibrary,
  buildSearchQueries,
  matchKeywordsInText,
  matchCategoriesForKeywords,
  applyExcludeKeywords,
  filterBuyerRelevance,
  shouldApplyBuyerFilter,
  dedupeRows,
  chunkQueries,
  runBatches,
  extractToken,
  createApifyClient,
  fetchUsageStatus,
  assertBillingModeAllowed,
  clearUsageCache,
  filterByPublicationPeriod,
};
