/**
 * One workflow item per discovered public post. Never fabricates empty fields.
 * sourcePostId is platform-qualified for Sheets match columns.
 */

const {
  matchKeywordsInText,
  matchCategoriesForKeywords,
  keywordLibrary,
} = require("./shared");

const { CATEGORY_BY_ID } = keywordLibrary;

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

const qualifyId = (platform, rawId) => {
  const id = asString(rawId);
  if (!id) return null;
  const prefix = `${platform}:`;
  if (id.toLowerCase().startsWith(prefix)) return id;
  return `${platform}:${id}`;
};

const normalizeLeadItem = (raw, context = {}) => {
  const platform = String(context.platform || raw.sourcePlatform || "unknown");
  const providerMeta = context.providerMetaName || "apify";
  const queries = context.queries || [];
  const collectedAt = context.collectedAt || new Date().toISOString();
  const content = asString(raw.content || raw.text || raw.postContent || raw.caption);
  const matchedKeywords =
    Array.isArray(raw.matchedKeywords) && raw.matchedKeywords.length
      ? raw.matchedKeywords.map(String)
      : matchKeywordsInText(content || "", queries);
  const matchedCategoryIds =
    Array.isArray(raw.matchedCategoryIds) && raw.matchedCategoryIds.length
      ? raw.matchedCategoryIds.map(String)
      : matchCategoriesForKeywords(matchedKeywords);
  const matchedCategories = matchedCategoryIds
    .map((id) => CATEGORY_BY_ID[id]?.label || id)
    .filter(Boolean);
  const matchedIntentIds = Array.isArray(raw.matchedIntentIds)
    ? raw.matchedIntentIds.map(String)
    : [];

  const author =
    raw.author && typeof raw.author === "object"
      ? {
          name: asString(raw.author.name || raw.author.fullName || raw.author.username),
          headline: asString(raw.author.headline || raw.author.title || raw.author.bio),
          profileUrl: asString(raw.author.profileUrl || raw.author.url),
          company: asString(raw.author.company),
        }
      : raw.userName || raw.username
        ? {
            name: asString(raw.userName || raw.username || raw.fullName),
            headline: asString(raw.biography),
            profileUrl: asString(raw.profileUrl || raw.userUrl),
            company: null,
          }
        : null;

  const engagement = {
    likes: asNumber(raw.engagement?.likes ?? raw.likes ?? raw.likesCount ?? raw.numLikes),
    comments: asNumber(
      raw.engagement?.comments ?? raw.comments ?? raw.commentsCount ?? raw.numComments
    ),
    reposts: asNumber(
      raw.engagement?.reposts ??
        raw.reposts ??
        raw.shares ??
        raw.retweetCount ??
        raw.numShares
    ),
  };
  const hasEngagement = Object.values(engagement).some((v) => v != null);
  const publishedAt = asString(
    raw.publishedAt || raw.postedAtISO || raw.timestamp || raw.date || raw.createdAt
  );
  const contentKind = content ? "full" : "missing";
  const metaProvider = context.metaProvider || "meta_lead_discovery";

  return {
    sourcePlatform: platform,
    sourcePostId: qualifyId(
      platform,
      raw.sourcePostId || raw.id || raw.postId || raw.shortcode || raw.urn
    ),
    sourcePostUrl: asString(raw.sourcePostUrl || raw.url || raw.postUrl || raw.link),
    content,
    contentKind,
    publishedAt,
    publishedAtVerified: publishedAt == null ? false : raw.publishedAtVerified === true,
    matchedKeywords,
    matchedCategoryIds,
    matchedCategories,
    matchedIntentIds,
    author: author && (author.name || author.profileUrl) ? author : null,
    engagement: hasEngagement ? engagement : null,
    dataProvider: providerMeta,
    collectedAt,
    candidateOpportunity: true,
    qualifiedLead: false,
    _meta: {
      provider: metaProvider,
      dataProvider: providerMeta,
      resource: context.resource || "lead",
      operation: context.operation || null,
      platform,
      fixture: Boolean(raw._fixture || context.fixture),
      contentKind,
    },
  };
};

const normalizeLeadItems = (rows, context = {}) =>
  (Array.isArray(rows) ? rows : []).map((row) => normalizeLeadItem(row, context));

module.exports = { normalizeLeadItem, normalizeLeadItems, qualifyId };
