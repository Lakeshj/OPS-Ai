/**
 * LinkedIn Lead Discovery — independent ceilings.
 * Max Leads is an output ceiling; Actor / raw / charge limits stay separate.
 */

/** Saved + sanitized Max Leads (maxResults) hard ceiling. */
const MAX_LEADS_HARD_CAP = 25000;

/**
 * Provider raw post collection budget ceiling (independent of Max Leads).
 * Raising Max Leads must not silently inflate Apify fetch volume past this.
 */
const RAW_POST_BUDGET_CAP = 500;

/** Explicit Max Actor Requests field ceiling. */
const MAX_ACTOR_REQUESTS_CAP = 40;

/**
 * Conservative auto Max Actor Requests when the field is empty.
 * Controlled tests often use 4 explicitly; auto stays spend-aware.
 */
const defaultMaxActorRequests = (finalCap) =>
  Math.min(
    Math.max(Math.max(8, Math.min(24, Math.ceil(Number(finalCap) / 4) + 4)), 1),
    MAX_ACTOR_REQUESTS_CAP
  );

const clampMaxLeads = (value, fallback = 100) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), 1), MAX_LEADS_HARD_CAP);
};

module.exports = {
  MAX_LEADS_HARD_CAP,
  RAW_POST_BUDGET_CAP,
  MAX_ACTOR_REQUESTS_CAP,
  defaultMaxActorRequests,
  clampMaxLeads,
};
