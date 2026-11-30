/**
 * X (Twitter) Lead Discovery Native (M12).
 * Independent of LinkedIn and Meta executors.
 */

const AppError = require("../utils/AppError");
const shared = require("./leadDiscovery/shared");
const { normalizeLeadItems, qualifyId } = require("./leadDiscovery/normalize");
const { runActorAndCollect } = require("./leadDiscovery/apifyRun");

const OPERATIONS = Object.freeze({
  discover_by_category: { id: "discover_by_category", label: "Discover Leads by Service Category" },
  discover_by_custom_keywords: { id: "discover_by_custom_keywords", label: "Discover Leads by Custom Keywords" },
  search_posts: { id: "search_posts", label: "Search Posts" },
  get_post_details: { id: "get_post_details", label: "Get Post Details" },
});

const ACTOR = Object.freeze({
  id: "apidojo/tweet-scraper",
  url: "https://apify.com/apidojo/tweet-scraper",
  note: "Public tweets matching search terms. Does not use X session cookies. Official X API recent search is not enabled until an X API credential is configured.",
});

const officialXUnsupported = () => ({
  supported: false,
  code: "X_LEAD_OFFICIAL_API_NOT_CONFIGURED",
  message:
    "Official X API v2 recent search requires a paid X developer app and Bearer token. That credential type is not connected in this workspace. Use the optional Apify tweet scraper for public posts, or connect X API later. Private DMs and unauthorized account access are not supported.",
});

const getCapability = ({ provider, operation }) => {
  const p = String(provider || "apify").toLowerCase();
  const op = String(operation || "");
  if (p === "x_api" || p === "official_x") {
    return officialXUnsupported();
  }
  if (p !== "apify") {
    return {
      supported: false,
      code: "X_LEAD_PROVIDER_UNKNOWN",
      message: `Unknown X Lead Discovery provider "${provider}".`,
    };
  }
  if (!OPERATIONS[op]) {
    return {
      supported: false,
      code: "X_LEAD_OPERATION_UNKNOWN",
      message: `Unknown operation "${op}".`,
    };
  }
  if (op === "get_post_details") {
    return {
      supported: true,
      limited: true,
      note: "Get Post Details uses a tweet URL/id search on the public Apify actor, not the official tweet lookup endpoint.",
    };
  }
  return { supported: true, actor: ACTOR };
};

const leadError = (message, code, status = 400) => new AppError(message, status, code);

const SECRET_KEY_RE =
  /(access[_-]?token|api[_-]?token|refresh[_-]?token|client[_-]?secret|cookie|authorization|^password$|^secret$|^token$)/i;

const stripSecretKeys = (value) => {
  if (Array.isArray(value)) return value.map(stripSecretKeys);
  if (!value || typeof value !== "object") return value;
  const next = {};
  for (const [key, nested] of Object.entries(value)) {
    if (SECRET_KEY_RE.test(key)) continue;
    next[key] = stripSecretKeys(nested);
  }
  return next;
};

const sanitizeXLeadDiscoveryNodeData = (data) => {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const next = stripSecretKeys(data);
  if (next.operation != null) next.operation = String(next.operation).trim();
  if (next.dataProvider != null) next.dataProvider = String(next.dataProvider).trim();
  if (next.maxResults != null) {
    const n = Number(next.maxResults);
    next.maxResults = Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 1), 100) : 25;
  }
  if (Array.isArray(next.categoryIds)) next.categoryIds = next.categoryIds.map(String);
  if (Array.isArray(next.customKeywords)) {
    next.customKeywords = next.customKeywords.map((k) => String(k).trim()).filter(Boolean);
  }
  if (Array.isArray(next.additionalKeywords)) {
    next.additionalKeywords = next.additionalKeywords.map((k) => String(k).trim()).filter(Boolean);
  }
  if (Array.isArray(next.excludeKeywords)) {
    next.excludeKeywords = next.excludeKeywords.map((k) => String(k).trim()).filter(Boolean);
  }
  if (next.publicationPeriod != null) {
    next.publicationPeriod = String(next.publicationPeriod).trim();
  }
  next.intentExpansion = next.intentExpansion === true;
  if (next.postUrl != null) next.postUrl = String(next.postUrl).trim();
  if (next.postId != null) next.postId = String(next.postId).trim();
  if (next.apifyCredentialId != null) {
    next.apifyCredentialId = String(next.apifyCredentialId).trim();
  }
  return next;
};

const mapTweetItem = (row) => ({
  sourcePlatform: "x",
  sourcePostId: qualifyId("x", row.id || row.id_str || row.conversationId),
  sourcePostUrl:
    row.url ||
    row.twitterUrl ||
    (row.id ? `https://x.com/i/web/status/${row.id}` : null),
  content: row.fullText || row.text || row.content,
  publishedAt: row.createdAt || row.timestamp,
  author: {
    name: row.author?.name || row.user?.name || row.name,
    headline: row.author?.description || row.user?.description,
    profileUrl:
      row.author?.url ||
      (row.author?.userName ? `https://x.com/${row.author.userName}` : null),
    company: null,
  },
  engagement: {
    likes: row.likeCount ?? row.favoriteCount,
    comments: row.replyCount,
    reposts: row.retweetCount,
  },
  _fixture: Boolean(row._fixture),
});

const buildActorInput = (operation, spec) => {
  if (operation === "get_post_details") {
    const url = String(spec.postUrl || "").trim();
    const id = String(spec.postId || "").trim();
    if (!url && !id) {
      throw leadError(
        "Tweet URL or ID is required for Get Post Details.",
        "X_LEAD_POST_URL_REQUIRED"
      );
    }
    return {
      startUrls: url ? [url] : [],
      twitterUrls: url ? [url] : [],
      tweetIDs: id ? [id] : [],
      maxItems: 1,
    };
  }
  const queries = spec.queries || [];
  return {
    searchTerms: queries.slice(0, 12),
    maxItems: spec.maxResults || 25,
    sort: spec.sortBy === "relevant" ? "Top" : "Latest",
  };
};

const collectTweets = async (spec) => {
  const cap = getCapability({ provider: spec.providerId, operation: spec.operation });
  if (!cap.supported) throw leadError(cap.message, cap.code);
  if (spec.live !== true && Array.isArray(spec.fixtureItems)) {
    return spec.fixtureItems.map(mapTweetItem);
  }
  if (spec.live !== true) {
    throw leadError(
      "Live Apify collection is required for X Lead Discovery. Connect an Apify credential and run live only after approval. Dummy tweets are not returned.",
      "X_LEAD_LIVE_REQUIRED"
    );
  }
  let client = spec.apifyClient;
  if (!client) {
    try {
      client = shared.createApifyClient({
        token: shared.extractToken(spec.credential),
        fetchImpl: spec.fetchImpl,
        actorId: ACTOR.id.replace("/", "~"),
      });
    } catch (err) {
      if (err?.code === "LINKEDIN_LEAD_APIFY_NOT_CONNECTED") {
        throw leadError(err.message, "X_LEAD_APIFY_NOT_CONNECTED");
      }
      throw err;
    }
  }
  const usage = await shared.fetchUsageStatus(client, {
    forceRefresh: true,
    cacheKey: spec.credential?.id || "x-apify",
  });
  const entitlement = shared.assertBillingModeAllowed(usage, spec.billingMode || "free");
  const input = buildActorInput(spec.operation, spec);
  const collected = await runActorAndCollect(client, {
    input,
    maxItems: spec.maxResults || 25,
    maxTotalChargeUsd: entitlement.maxTotalChargeUsd,
    signal: spec.signal,
  });
  return (collected.items || []).map(mapTweetItem);
};

const resolveApifyCredential = async (data, context) => {
  if (context.apifyCredential || context.credential) {
    return context.apifyCredential || context.credential;
  }
  if (context.apifyClient) return { secret: { apiToken: "injected" } };
  const credentialId = String(data.apifyCredentialId || "").trim();
  if (!credentialId) return null;
  const workspaceId = String(context.workspaceId || context.workspace?.id || "").trim();
  if (!workspaceId) return null;
  const credentials = require("../modules/workflows/credentials.service");
  return credentials.getForWorkspace(credentialId, workspaceId);
};

const executeXLeadDiscoveryNode = async (node, context = {}) => {
  const data = sanitizeXLeadDiscoveryNodeData(node.data || {});
  const operation = data.operation || "discover_by_category";
  const providerId = String(data.dataProvider || "apify").toLowerCase();
  const inputItems = Array.isArray(context.inputItems) ? context.inputItems : [];
  const apifyCredential = await resolveApifyCredential(data, context);

  if (providerId === "x_api" || providerId === "official_x") {
    throw leadError(officialXUnsupported().message, officialXUnsupported().code);
  }

  let queries = [];
  let queryPlan = null;
  if (operation !== "get_post_details") {
    queryPlan = shared.buildSearchQueries({
      mode: operation === "discover_by_category" ? "category" : "custom",
      categoryIds: data.categoryIds,
      customKeywords: data.customKeywords || data.searchKeywords,
      additionalKeywords: data.additionalKeywords,
      intentExpansion: data.intentExpansion === true,
      intentIds: data.intentIds,
      maxQueries: data.maxQueries || 500,
    });
    queries = queryPlan.queries || [];
    if (!queries.length) {
      throw leadError(
        operation === "discover_by_category"
          ? "Select at least one service category."
          : "Provide at least one search keyword.",
        "X_LEAD_KEYWORDS_REQUIRED"
      );
    }
  }

  const batch = shared.chunkQueries(queries.length ? queries : ["_post"], 12);
  let raw = await collectTweets({
    operation,
    providerId,
    queries,
    maxResults: data.maxResults || 25,
    postUrl: data.postUrl,
    postId: data.postId,
    sortBy: data.sortBy || "recent",
    live: data.live === true || context.live === true,
    credential: apifyCredential,
    apifyClient: context.apifyClient,
    fetchImpl: context.apifyFetchImpl || context.fetchImpl,
    billingMode: data.apifyBillingMode || "free",
    fixtureItems: context.fixtureItems,
    signal: context.signal,
  });

  raw = shared.filterByPublicationPeriod(raw, data.publicationPeriod);
  let rows = shared.dedupeRows(raw).rows || [];
  if (shared.shouldApplyBuyerFilter(operation)) {
    const filtered = shared.filterBuyerRelevance(rows, {
      operation,
      sortBy: data.sortBy || "recent",
      categoryIds: data.categoryIds,
      maxResults: data.maxResults || 25,
    });
    rows = filtered.rows || rows;
  }
  let items = normalizeLeadItems(rows, {
    metaProvider: "x_lead_discovery",
    providerMetaName: providerId,
    platform: "x",
    operation,
    queries,
    resource: operation === "search_posts" || operation === "get_post_details" ? "post" : "lead",
    fixture: Boolean(context.fixtureItems),
  }).map((json) => ({ json }));

  if (operation === "discover_by_category" || operation === "discover_by_custom_keywords") {
    const excluded = shared.applyExcludeKeywords(items, {
      excludeKeywords: data.excludeKeywords,
      excludeMatchMode: data.excludeMatchMode || "phrase",
    });
    items = excluded.items;
  }

  return {
    items,
    output: {
      resource: operation === "get_post_details" || operation === "search_posts" ? "post" : "lead",
      operation,
      dataProvider: providerId,
      platforms: ["x"],
      rowCount: items.length,
      queryCount: queries.length,
      truncatedQueries: Boolean(queryPlan?.truncated),
      continuation: batch.totalQueries > 12
        ? { remainingQueries: batch.totalQueries - 12, nextOffset: 12 }
        : null,
      capabilities: [getCapability({ provider: providerId, operation })],
      actor: ACTOR,
      candidateNote:
        "Results are candidate opportunities from public posts — not automatically qualified leads. No contact enrichment.",
      inputItemCount: inputItems.length,
    },
  };
};

const getXLeadDiscoveryCatalog = () => ({
  operations: Object.values(OPERATIONS),
  providers: [
    { id: "apify", label: "Apify tweet scraper (optional)", supported: true, actor: ACTOR },
    {
      id: "official_x",
      label: "Official X API v2",
      supported: false,
      reason: officialXUnsupported().message,
    },
  ],
  library: shared.getPublicLibrary(),
  publicationPeriods: ["past-day", "past-week", "past-month", "any"],
  sortBy: ["recent", "relevant"],
});

const getApifyUsageStatus = async (credential, options = {}) => {
  if (!credential) {
    return {
      available: false,
      connected: false,
      reason: "Select an Apify credential to load usage.",
      free: null,
      paid: null,
      sharedAllowance: true,
    };
  }
  const client =
    options.apifyClient ||
    shared.createApifyClient({
      token: shared.extractToken(credential),
      fetchImpl: options.fetchImpl,
      actorId: ACTOR.id.replace("/", "~"),
    });
  return shared.fetchUsageStatus(client, {
    forceRefresh: options.forceRefresh,
    cacheKey: credential.id || "x-apify",
  });
};

module.exports = {
  OPERATIONS,
  ACTOR,
  getCapability,
  sanitizeXLeadDiscoveryNodeData,
  executeXLeadDiscoveryNode,
  getXLeadDiscoveryCatalog,
  getApifyUsageStatus,
};
