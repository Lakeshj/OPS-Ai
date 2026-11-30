/**
 * Meta Lead Discovery Native (M11) — Facebook / Instagram public discovery.
 * Independent of LinkedIn executor, Instagram Native, Facebook Page Native, Meta Ads.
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

const ACTORS = Object.freeze({
  facebook_search: Object.freeze({
    id: "apify/facebook-search-scraper",
    url: "https://apify.com/apify/facebook-search-scraper",
    note: "Public Facebook search results. Not Graph API. No session cookies.",
  }),
  instagram_hashtag: Object.freeze({
    id: "apify/instagram-hashtag-scraper",
    url: "https://apify.com/apify/instagram-hashtag-scraper",
    note: "Public Instagram hashtag posts. Keyword phrases are reduced to hashtag tokens. Not full-text Graph search.",
  }),
});

const graphUnsupported = (operation) => ({
  supported: false,
  code: "META_LEAD_GRAPH_SEARCH_UNSUPPORTED",
  message:
    "Facebook and Instagram Graph APIs do not provide public keyword search of third-party posts. Use Apify (public-content actors) or the Facebook Page / Instagram Native nodes for content you already administer. Private groups, DMs, and private search history are not collected.",
  operation,
});

const getCapability = ({ provider, operation, platform }) => {
  const p = String(provider || "apify").toLowerCase();
  const op = String(operation || "");
  if (p === "official_graph" || p === "meta_graph") {
    return graphUnsupported(op);
  }
  if (p !== "apify") {
    return {
      supported: false,
      code: "META_LEAD_PROVIDER_UNKNOWN",
      message: `Unknown Meta Lead Discovery provider "${provider}".`,
    };
  }
  if (!OPERATIONS[op]) {
    return {
      supported: false,
      code: "META_LEAD_OPERATION_UNKNOWN",
      message: `Unknown operation "${op}".`,
    };
  }
  if (platform === "instagram" && op === "search_posts") {
    return {
      supported: true,
      limited: true,
      note: "Instagram discovery uses public hashtags derived from keywords, not unrestricted Graph keyword search.",
    };
  }
  return { supported: true, actor: platform === "instagram" ? ACTORS.instagram_hashtag : ACTORS.facebook_search };
};

const resolvePlatforms = (value) => {
  const v = String(value || "facebook").toLowerCase();
  if (v === "both") return ["facebook", "instagram"];
  if (v === "instagram") return ["instagram"];
  return ["facebook"];
};

const leadError = (message, code, status = 400) => {
  const err = new AppError(message, status, code);
  return err;
};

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

const sanitizeMetaLeadDiscoveryNodeData = (data) => {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const next = stripSecretKeys(data);
  if (next.operation != null) next.operation = String(next.operation).trim();
  if (next.dataProvider != null) next.dataProvider = String(next.dataProvider).trim();
  if (next.metaPlatform != null) next.metaPlatform = String(next.metaPlatform).trim();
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
  if (next.apifyCredentialId != null) {
    next.apifyCredentialId = String(next.apifyCredentialId).trim();
  }
  return next;
};

const queryToHashtags = (queries) => {
  const tags = [];
  const seen = new Set();
  for (const q of queries || []) {
    const token = String(q || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, 32);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    tags.push(token);
    if (tags.length >= 8) break;
  }
  return tags;
};

const mapFacebookItem = (row) => ({
  sourcePlatform: "facebook",
  sourcePostId: qualifyId("facebook", row.id || row.postId),
  sourcePostUrl: row.url || row.postUrl || row.link,
  content: row.text || row.message || row.content,
  publishedAt: row.time || row.timestamp || row.date,
  author: {
    name: row.user?.name || row.pageName || row.authorName,
    profileUrl: row.user?.url || row.pageUrl,
    company: row.pageName || null,
  },
  engagement: {
    likes: row.likesCount ?? row.likes,
    comments: row.commentsCount ?? row.comments,
    shares: row.sharesCount ?? row.shares,
  },
  _fixture: Boolean(row._fixture),
});

const mapInstagramItem = (row) => ({
  sourcePlatform: "instagram",
  sourcePostId: qualifyId("instagram", row.id || row.shortCode || row.shortcode),
  sourcePostUrl: row.url || row.postUrl,
  content: row.caption || row.text || row.content,
  publishedAt: row.timestamp || row.takenAt,
  author: {
    name: row.ownerFullName || row.ownerUsername,
    profileUrl: row.ownerUsername
      ? `https://www.instagram.com/${row.ownerUsername}/`
      : null,
  },
  engagement: {
    likes: row.likesCount,
    comments: row.commentsCount,
  },
  _fixture: Boolean(row._fixture),
});

const buildActorInput = (platform, operation, spec) => {
  if (operation === "get_post_details") {
    const url = String(spec.postUrl || "").trim();
    if (!url) {
      throw leadError("Post URL is required for Get Post Details.", "META_LEAD_POST_URL_REQUIRED");
    }
    if (platform === "instagram") {
      return { directUrls: [url], resultsType: "posts", resultsLimit: 1 };
    }
    return { startUrls: [{ url }], maxPosts: 1 };
  }
  const queries = spec.queries || [];
  if (platform === "instagram") {
    return {
      hashtags: queryToHashtags(queries),
      resultsLimit: spec.maxResults || 25,
      resultsType: "posts",
    };
  }
  return {
    searchQuery: spec.searchQuery || queries[0] || "",
    maxPosts: spec.maxResults || 25,
    searchType: "posts",
  };
};

const apifyClientFor = (spec, actorId) => {
  if (spec.apifyClient) return spec.apifyClient;
  try {
    return shared.createApifyClient({
      token: shared.extractToken(spec.credential),
      fetchImpl: spec.fetchImpl,
      actorId,
    });
  } catch (err) {
    if (err?.code === "LINKEDIN_LEAD_APIFY_NOT_CONNECTED") {
      throw leadError(err.message, "META_LEAD_APIFY_NOT_CONNECTED");
    }
    throw err;
  }
};

const collectPlatform = async (platform, spec) => {
  const cap = getCapability({
    provider: spec.providerId,
    operation: spec.operation,
    platform,
  });
  if (!cap.supported) {
    throw leadError(cap.message, cap.code);
  }
  if (spec.live !== true && Array.isArray(spec.fixtureItems)) {
    return spec.fixtureItems.map((row) =>
      platform === "instagram" ? mapInstagramItem(row) : mapFacebookItem(row)
    );
  }
  if (spec.live !== true) {
    throw leadError(
      "Live Apify collection is required for Meta Lead Discovery. Connect an Apify credential, set billing mode, and run live only after approval. Dummy posts are not returned.",
      "META_LEAD_LIVE_REQUIRED"
    );
  }
  const actor = platform === "instagram" ? ACTORS.instagram_hashtag : ACTORS.facebook_search;
  const client = apifyClientFor(spec, actor.id.replace("/", "~"));
  const usage = await shared.fetchUsageStatus(client, {
    forceRefresh: true,
    cacheKey: spec.credential?.id || "meta-apify",
  });
  const entitlement = shared.assertBillingModeAllowed(usage, spec.billingMode || "free");
  const input = buildActorInput(platform, spec.operation, spec);
  if (platform === "instagram" && (!input.hashtags || !input.hashtags.length) && spec.operation !== "get_post_details") {
    throw leadError(
      "Could not derive Instagram hashtags from the selected keywords.",
      "META_LEAD_HASHTAGS_REQUIRED"
    );
  }
  const mapRow = (row) =>
    platform === "instagram" ? mapInstagramItem(row) : mapFacebookItem(row);
  if (platform === "facebook" && spec.operation !== "get_post_details") {
    const querySlice = (spec.queries || []).slice(0, 8);
    const merged = [];
    for (const searchQuery of querySlice) {
      const page = await runActorAndCollect(client, {
        input: buildActorInput(platform, spec.operation, { ...spec, searchQuery }),
        maxItems: spec.maxResults || 25,
        maxTotalChargeUsd: entitlement.maxTotalChargeUsd,
        signal: spec.signal,
      });
      merged.push(...(page.items || []).map(mapRow));
    }
    return merged;
  }
  const collected = await runActorAndCollect(client, {
    input,
    maxItems: spec.maxResults || 25,
    maxTotalChargeUsd: entitlement.maxTotalChargeUsd,
    signal: spec.signal,
  });
  return (collected.items || []).map(mapRow);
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

const executeMetaLeadDiscoveryNode = async (node, context = {}) => {
  const data = sanitizeMetaLeadDiscoveryNodeData(node.data || {});
  const operation = data.operation || "discover_by_category";
  const providerId = String(data.dataProvider || "apify").toLowerCase();
  const platforms = resolvePlatforms(data.metaPlatform);
  const inputItems = Array.isArray(context.inputItems) ? context.inputItems : [];
  const apifyCredential = await resolveApifyCredential(data, context);

  if (providerId === "official_graph" || providerId === "meta_graph") {
    throw leadError(graphUnsupported(operation).message, graphUnsupported(operation).code);
  }

  let queries = [];
  let queryPlan = null;
  if (operation === "get_post_details") {
    if (!String(data.postUrl || "").trim()) {
      throw leadError("Post URL is required.", "META_LEAD_POST_URL_REQUIRED");
    }
  } else {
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
        "META_LEAD_KEYWORDS_REQUIRED"
      );
    }
  }

  const batch = shared.chunkQueries(queries.length ? queries : ["_post"], 8);
  let raw = [];
  const perPlatformMeta = [];
  for (const platform of platforms) {
    const items = await collectPlatform(platform, {
      operation,
      providerId,
      queries,
      maxResults: data.maxResults || 25,
      postUrl: data.postUrl,
      live: data.live === true || context.live === true,
      credential: apifyCredential,
      apifyClient: context.apifyClient,
      fetchImpl: context.apifyFetchImpl || context.fetchImpl,
      billingMode: data.apifyBillingMode || "free",
      fixtureItems: context.fixtureItems?.[platform] || context.fixtureItems,
      signal: context.signal,
    });
    raw = raw.concat(items);
    perPlatformMeta.push({ platform, count: items.length });
  }

  const { batches, remaining } = {
    batches: batch.batches,
    remaining: batch.totalQueries > 8 ? batch.totalQueries - 8 : 0,
  };
  void remaining;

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
    metaProvider: "meta_lead_discovery",
    providerMetaName: providerId,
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
      platforms,
      rowCount: items.length,
      queryCount: queries.length,
      truncatedQueries: Boolean(queryPlan?.truncated),
      continuation: batch.totalQueries > 8
        ? { remainingQueries: batch.totalQueries - 8, nextOffset: 8 }
        : null,
      capabilities: platforms.map((platform) =>
        getCapability({ provider: providerId, operation, platform })
      ),
      perPlatformMeta,
      actors: ACTORS,
      candidateNote:
        "Results are candidate opportunities from public posts — not automatically qualified leads. No contact enrichment.",
      inputItemCount: inputItems.length,
    },
  };
};

const getMetaLeadDiscoveryCatalog = () => ({
  operations: Object.values(OPERATIONS),
  platforms: [
    { id: "facebook", label: "Facebook" },
    { id: "instagram", label: "Instagram" },
    { id: "both", label: "Facebook and Instagram" },
  ],
  providers: [
    {
      id: "apify",
      label: "Apify (public-content actors)",
      supported: true,
      actors: ACTORS,
    },
    {
      id: "official_graph",
      label: "Official Meta Graph API",
      supported: false,
      reason: graphUnsupported("discover_by_category").message,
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
      actorId: ACTORS.facebook_search.id.replace("/", "~"),
    });
  return shared.fetchUsageStatus(client, {
    forceRefresh: options.forceRefresh,
    cacheKey: credential.id || "meta-apify",
  });
};

module.exports = {
  OPERATIONS,
  ACTORS,
  getCapability,
  resolvePlatforms,
  sanitizeMetaLeadDiscoveryNodeData,
  executeMetaLeadDiscoveryNode,
  getMetaLeadDiscoveryCatalog,
  getApifyUsageStatus,
};
