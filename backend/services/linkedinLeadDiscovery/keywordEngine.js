/**
 * Keyword resolution + intent expansion for LinkedIn Lead Discovery.
 * Preserves all original selected keywords; expands via service stems only.
 */

const {
  CATEGORY_BY_ID,
  INTENT_BY_ID,
  INTENT_VARIATIONS,
  SERVICE_CATEGORIES,
} = require("./keywordLibrary");
const { parseKeywordList } = require("./keywordList");
const {
  normalizeSearchStrategy,
  prependBuyerPriorityVariants,
} = require("./buyerPriorityVariants");
const {
  normalizeGeoMode,
  applyGeographicSearchAllocation,
  parseCountryList,
  stripGeoLocationSuffix,
} = require("./geography");
const {
  MAX_LEADS_HARD_CAP,
  clampMaxLeads,
} = require("./limits");
const { chunkQueries } = require("./nativeCollection/queryBatcher");
const { buildSearchQuery } = require("./apify/inputMapper");

const normalizeKey = (value) =>
  String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

const normalizeLeadLimitMode = (mode) => {
  const raw = String(mode || "")
    .trim()
    .toLowerCase();
  if (raw === "per_category" || raw === "per-category" || raw === "percategory") {
    return "per_category";
  }
  return "total";
};

/**
 * Deterministic per-category targets for Max Leads.
 * total → split max across categories (remainder to earliest ids).
 * per_category → each category gets maxLeads.
 */
const allocateCategoryTargets = ({
  maxLeads = 25,
  categoryIds = [],
  leadLimitMode = "total",
} = {}) => {
  const mode = normalizeLeadLimitMode(leadLimitMode);
  const max = clampMaxLeads(maxLeads, 100);
  const ids = (Array.isArray(categoryIds) ? categoryIds : []).filter((id) =>
    CATEGORY_BY_ID[id]
  );
  const n = ids.length || 1;
  /** @type {Record<string, number>} */
  const targets = {};
  if (!ids.length) {
    return {
      leadLimitMode: mode,
      configuredMaxLeads: max,
      selectedCategoryCount: 0,
      categorySearchTargets: targets,
      effectiveMaxOutput: max,
      potentialMaxOutput: max,
      completeCategoryCoverage: false,
    };
  }
  if (mode === "per_category") {
    for (const id of ids) targets[id] = max;
    const potential = max * n;
    return {
      leadLimitMode: mode,
      configuredMaxLeads: max,
      selectedCategoryCount: n,
      categorySearchTargets: targets,
      effectiveMaxOutput: Math.min(potential, MAX_LEADS_HARD_CAP),
      potentialMaxOutput: potential,
      completeCategoryCoverage: true,
    };
  }
  // total — fair split
  const base = Math.floor(max / n);
  let rem = max % n;
  if (base === 0) {
    // Fewer leads than categories — first `max` categories get 1.
    for (let i = 0; i < ids.length; i += 1) {
      targets[ids[i]] = i < max ? 1 : 0;
    }
  } else {
    for (const id of ids) {
      targets[id] = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
    }
  }
  return {
    leadLimitMode: mode,
    configuredMaxLeads: max,
    selectedCategoryCount: n,
    categorySearchTargets: targets,
    effectiveMaxOutput: max,
    potentialMaxOutput: max,
    completeCategoryCoverage: base > 0 || max >= n,
  };
};

/**
 * Round-robin interleave of per-category query lists so later categories
 * are not starved by early Actor batch budgets.
 */
const interleaveByCategory = (lists) => {
  const queues = (Array.isArray(lists) ? lists : [])
    .map((entry) => ({
      categoryId: entry.categoryId || null,
      queries: [...(entry.queries || [])],
    }))
    .filter((q) => q.queries.length);
  const out = [];
  const ownership = [];
  let remaining = queues.reduce((sum, q) => sum + q.queries.length, 0);
  while (remaining > 0) {
    for (const q of queues) {
      if (!q.queries.length) continue;
      const next = q.queries.shift();
      out.push(next);
      ownership.push(q.categoryId);
      remaining -= 1;
    }
  }
  return { queries: out, queryCategoryIds: ownership };
};

const uniquePreserveOrder = (values) => {
  const seen = new Set();
  const out = [];
  for (const raw of values) {
    const text = String(raw || "").trim().replace(/\s+/g, " ");
    if (!text) continue;
    const key = normalizeKey(text);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
};

const INTENT_PREFIX_RE =
  /^(looking for|need(?: an?)?|seeking|hiring|exploring|shortlisting|onboarding|suggest(?:ing)?|outsourcing)\b/i;

/** True when a phrase already embeds an intent-like opener (avoid double intent). */
const alreadyHasIntent = (phrase) => INTENT_PREFIX_RE.test(String(phrase || "").trim());

const applyIntentTemplate = (template, stem) => {
  const cleanStem = String(stem || "")
    .trim()
    .replace(/\s+/g, " ");
  if (!cleanStem) return "";
  // Avoid "Looking for Looking for …" and "agency agency search".
  if (alreadyHasIntent(cleanStem)) return "";
  let filled = String(template).replace(/\{stem\}/gi, cleanStem);
  filled = filled.replace(/\s+/g, " ").trim();
  // Drop malformed doubles like "SEO agency agency search" when stem ends with agency and template adds it.
  if (/\bagency agency\b/i.test(filled)) {
    filled = filled.replace(/\bagency agency\b/i, "agency");
  }
  if (/\bpartner partner\b/i.test(filled)) {
    filled = filled.replace(/\bpartner partner\b/i, "partner");
  }
  return filled;
};

const resolveCategoryIds = (rawIds) => {
  if (rawIds === "all" || rawIds === true) {
    return SERVICE_CATEGORIES.map((c) => c.id);
  }
  const list = Array.isArray(rawIds)
    ? rawIds
    : String(rawIds || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  return list.filter((id) => CATEGORY_BY_ID[id]);
};

const resolveIntentIds = (rawIds, enabled) => {
  if (!enabled) return [];
  if (rawIds === "all" || rawIds == null || rawIds === "") {
    return INTENT_VARIATIONS.map((i) => i.id);
  }
  const list = Array.isArray(rawIds)
    ? rawIds
    : String(rawIds || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  return list.filter((id) => INTENT_BY_ID[id]);
};

/**
 * Build the executable query list for a discovery run.
 * Original library keywords are always kept when selected.
 * Intent expansion only applies to curated service stems (and short custom stems).
 */
const buildSearchQueries = ({
  mode,
  categoryIds,
  customKeywords,
  additionalKeywords,
  keywordOverrides,
  intentExpansion,
  intentIds,
  maxQueries = 500,
  leadLimitMode = "total",
  maxLeads = null,
  balanceCategories = true,
  searchStrategy = "existing",
  geoMode = "global",
  priorityCountries = ["IN"],
  indiaSharePercent = 70,
} = {}) => {
  const selectedCategoryIds = resolveCategoryIds(categoryIds);
  const strategy = normalizeSearchStrategy(searchStrategy);
  // Direct Keyword Search: masters + additional only — no intent / buyer / geo rewrite.
  const directMode = strategy === "direct";
  const intents = resolveIntentIds(
    intentIds,
    !directMode && intentExpansion === true
  );
  const geo = directMode ? "global" : normalizeGeoMode(geoMode);
  const originals = [];
  const expanded = [];
  const matchedCategories = [];
  /** @type {Array<{categoryId: string|null, queries: string[]}>} */
  let perCategoryLists = [];

  if (mode === "category" || mode === "discover_by_category") {
    for (const id of selectedCategoryIds) {
      const cat = CATEGORY_BY_ID[id];
      if (!cat) continue;
      matchedCategories.push(id);
      const override = keywordOverrides?.[id];
      const baseKeywords = Array.isArray(override) && override.length
        ? override.map(String)
        : [...cat.keywords];
      originals.push(...baseKeywords);
      const catQueries = [...baseKeywords];
      if (intents.length) {
        for (const stem of cat.serviceStems) {
          for (const intentId of intents) {
            const intent = INTENT_BY_ID[intentId];
            if (!intent) continue;
            const q = applyIntentTemplate(intent.template, stem);
            if (q) {
              expanded.push({
                query: q,
                intentId,
                categoryId: id,
                stem,
              });
              catQueries.push(q);
            }
          }
        }
      }
      perCategoryLists.push({
        categoryId: id,
        queries: uniquePreserveOrder(catQueries),
      });
    }
  } else if (mode === "custom" || mode === "discover_by_custom_keywords") {
    const customs = parseKeywordList(customKeywords);
    originals.push(...customs);
    if (intents.length) {
      for (const stem of customs) {
        // Only expand short stems; full sentences stay as originals.
        if (alreadyHasIntent(stem) || stem.split(/\s+/).length > 6) continue;
        for (const intentId of intents) {
          const intent = INTENT_BY_ID[intentId];
          if (!intent) continue;
          const q = applyIntentTemplate(intent.template, stem);
          if (q) expanded.push({ query: q, intentId, categoryId: null, stem });
        }
      }
    }
  } else if (mode === "search_posts") {
    const keywords = parseKeywordList(customKeywords);
    originals.push(...keywords);
  }

  const additionalParsed = parseKeywordList(additionalKeywords);
  originals.push(...additionalParsed);
  if (additionalParsed.length && perCategoryLists.length) {
    // Spread additional keywords across category lists (first list) without replacing masters.
    perCategoryLists[0].queries = uniquePreserveOrder([
      ...perCategoryLists[0].queries,
      ...additionalParsed,
    ]);
  } else if (additionalParsed.length) {
    perCategoryLists.push({
      categoryId: null,
      queries: [...additionalParsed],
    });
  }

  // Buyer Priority prepends additive variants; masters remain. Never for Direct.
  let buyerPriorityVariantsAdded = 0;
  if (
    !directMode &&
    strategy === "buyer_priority" &&
    perCategoryLists.length
  ) {
    const before = perCategoryLists.reduce(
      (n, e) => n + (e.queries?.length || 0),
      0
    );
    perCategoryLists = prependBuyerPriorityVariants(perCategoryLists);
    const after = perCategoryLists.reduce(
      (n, e) => n + (e.queries?.length || 0),
      0
    );
    buyerPriorityVariantsAdded = Math.max(0, after - before);
  }

  const additionalCount = additionalParsed.length;
  const originalQueries = uniquePreserveOrder(originals);
  const expandedQueries = uniquePreserveOrder(expanded.map((e) => e.query));
  // Prefer originals first, then expansions not already covered.
  // Buyer priority already reordered per-category lists (variants first).
  const combinedFlat = uniquePreserveOrder([
    ...(strategy === "buyer_priority"
      ? perCategoryLists.flatMap((e) => e.queries || [])
      : []),
    ...originalQueries,
    ...expandedQueries,
  ]);
  const ceiling = Math.min(
    Math.max(Number(maxQueries) || 500, 1),
    2000
  );

  let queries;
  let queryCategoryIds = [];
  let truncated = false;
  if (
    balanceCategories &&
    perCategoryLists.length > 1 &&
    (mode === "category" || mode === "discover_by_category")
  ) {
    const interleaved = interleaveByCategory(perCategoryLists);
    truncated = interleaved.queries.length > ceiling;
    queries = truncated
      ? interleaved.queries.slice(0, ceiling)
      : interleaved.queries;
    queryCategoryIds = truncated
      ? interleaved.queryCategoryIds.slice(0, ceiling)
      : interleaved.queryCategoryIds;
    // Deduplicate while preserving first-seen interleaved order.
    const seen = new Set();
    const dedupedQ = [];
    const dedupedC = [];
    for (let i = 0; i < queries.length; i += 1) {
      const key = normalizeKey(queries[i]);
      if (seen.has(key)) continue;
      seen.add(key);
      dedupedQ.push(queries[i]);
      dedupedC.push(queryCategoryIds[i] || null);
    }
    queries = dedupedQ;
    queryCategoryIds = dedupedC;
    if (queries.length > ceiling) {
      truncated = true;
      queries = queries.slice(0, ceiling);
      queryCategoryIds = queryCategoryIds.slice(0, ceiling);
    }
  } else {
    truncated = combinedFlat.length > ceiling;
    queries = truncated ? combinedFlat.slice(0, ceiling) : combinedFlat;
  }

  // Geographic search allocation (location-oriented query suffixes only).
  // Direct Keyword Search never appends geography to configured keywords.
  let geoAllocation = {
    mode: geo,
    indiaFocused: 0,
    global: queries.length,
    interleaved: false,
  };
  if (!directMode && geo !== "global" && queries.length) {
    const geoPlan = applyGeographicSearchAllocation(queries, {
      geoMode: geo,
      priorityCountries: parseCountryList(priorityCountries),
      indiaSharePercent,
    });
    queries = geoPlan.queries;
    geoAllocation = geoPlan.allocation;
  }

  const limitPlan = allocateCategoryTargets({
    maxLeads: maxLeads != null ? maxLeads : 25,
    categoryIds: matchedCategories,
    leadLimitMode,
  });

  return {
    categoryIds: matchedCategories,
    intentIds: intents,
    searchStrategy: strategy,
    geoMode: geo,
    geoAllocation,
    buyerPriorityVariantsAdded,
    originalKeywords: originalQueries,
    expandedKeywords: expandedQueries.filter(
      (q) => !originalQueries.some((o) => normalizeKey(o) === normalizeKey(q))
    ),
    queries,
    queryCategoryIds,
    queryCount: queries.length,
    truncated,
    maxQueries: ceiling,
    additionalKeywordCount: additionalCount,
    additionalKeywords: additionalParsed,
    leadLimit: limitPlan,
    directMode,
  };
};

/**
 * Plan which configured keywords are covered under an Actor request cap.
 * Uses the same OR-batching rules as Apify discovery (no live Actor start).
 */
const planActorKeywordCoverage = ({
  queries = [],
  configuredKeywords = null,
  searchStrategy = "existing",
  maxActorRequests = 4,
  queryBatchSize = null,
} = {}) => {
  const strategy = normalizeSearchStrategy(searchStrategy);
  const batchSize =
    queryBatchSize != null
      ? Math.min(Math.max(Number(queryBatchSize) || 5, 1), 10)
      : strategy === "buyer_priority"
        ? 3
        : strategy === "direct"
          ? 5
          : 5;
  const list = Array.isArray(queries) ? queries.map(String) : [];
  const configured = uniquePreserveOrder(
    Array.isArray(configuredKeywords) && configuredKeywords.length
      ? configuredKeywords.map(String)
      : list.map((q) => stripGeoLocationSuffix(q))
  );
  const plan = chunkQueries(list, batchSize);
  const cap = Math.min(
    Math.max(Math.round(Number(maxActorRequests) || 0), 0),
    plan.batchCount || 0
  );
  const executedBatches = plan.batches.slice(0, cap);
  const searchedQueries = executedBatches.flatMap((b) => b.queries || []);
  const searchedKeys = new Set(
    searchedQueries.map((q) => normalizeKey(stripGeoLocationSuffix(q)))
  );
  const searchedKeywords = configured.filter((k) =>
    searchedKeys.has(normalizeKey(k))
  );
  const unsearchedKeywords = configured.filter(
    (k) => !searchedKeys.has(normalizeKey(k))
  );
  const actorSearches = executedBatches.map((b, i) => ({
    batchIndex: i,
    queryCount: (b.queries || []).length,
    search: buildSearchQuery(b.queries || []),
    queries: b.queries || [],
  }));
  return {
    searchStrategy: strategy,
    configuredKeywordCount: configured.length,
    uniqueConfiguredKeywords: configured,
    plannedQueryCount: list.length,
    plannedActorStarts: plan.batchCount,
    queryBatchSize: batchSize,
    maxActorRequests: Number(maxActorRequests) || 0,
    actorStartsUnderCap: executedBatches.length,
    searchedKeywordCount: searchedKeywords.length,
    unsearchedKeywordCount: unsearchedKeywords.length,
    searchedKeywords,
    unsearchedKeywords,
    coverageRatio:
      configured.length > 0 ? searchedKeywords.length / configured.length : 1,
    incompleteCoverage: unsearchedKeywords.length > 0,
    actorSearches,
  };
};

const matchKeywordsInText = (text, queries) => {
  const hay = normalizeKey(text);
  if (!hay) return [];
  return (queries || []).filter((q) => hay.includes(normalizeKey(q)));
};

/** Controlled grammatical variants for strict master phrases (articles only). */
const phraseVariants = (phrase) => {
  const base = String(phrase || "").trim().replace(/\s+/g, " ");
  if (!base) return [];
  const out = new Set([base]);
  // "Looking for a X" ↔ "Looking for X"
  out.add(base.replace(/\blooking for an?\s+/i, "Looking for "));
  out.add(base.replace(/\blooking for\s+/i, "Looking for a "));
  out.add(base.replace(/\bneed an?\s+/i, "Need "));
  out.add(base.replace(/\bneed\s+/i, "Need a "));
  out.add(base.replace(/\bseeking an?\s+/i, "Seeking "));
  // Normalize punctuation variants
  out.add(base.replace(/[’']/g, "'"));
  out.add(base.replace(/[–—]/g, "-"));
  return [...out].map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
};

const findPhraseInText = (hay, phrase) => {
  for (const variant of phraseVariants(phrase)) {
    const needle = normalizeKey(variant);
    if (!needle || needle.length < 6) continue;
    const idx = hay.indexOf(needle);
    if (idx >= 0) {
      const matchType =
        normalizeKey(phrase) === needle ? "exact" : "article_variation";
      return {
        matchedText: hay.slice(idx, idx + needle.length),
        matchType,
      };
    }
  }
  return null;
};

/**
 * Match registered master phrases against post content.
 * Never fabricates matches. Standalone intent words are insufficient.
 */
const matchMasterPhrases = (
  text,
  { categoryIds, phrases } = {}
) => {
  const hay = normalizeKey(text);
  if (!hay) return [];
  const cats =
    Array.isArray(categoryIds) && categoryIds.length
      ? SERVICE_CATEGORIES.filter((c) => categoryIds.includes(c.id))
      : SERVICE_CATEGORIES;
  const extra = Array.isArray(phrases)
    ? phrases.map(String).filter(Boolean)
    : [];
  const hits = [];
  const seen = new Set();

  const pushHit = (phrase, categoryId, categoryLabel, hit) => {
    const key = `${categoryId || ""}::${normalizeKey(phrase)}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({
      phrase,
      matchedText: hit.matchedText,
      categoryId: categoryId || null,
      categoryLabel: categoryLabel || null,
      matchType: hit.matchType,
      buyerIntentEvidence: true,
    });
  };

  for (const cat of cats) {
    for (const kw of cat.keywords) {
      const hit = findPhraseInText(hay, kw);
      if (hit) pushHit(kw, cat.id, cat.label, hit);
    }
  }
  for (const phrase of extra) {
    const hit = findPhraseInText(hay, phrase);
    if (hit) pushHit(phrase, null, null, hit);
  }
  return hits;
};

/**
 * M13.2.12 — Deduplicate phrases for display/Sheets output only.
 * Keeps first occurrence; preserves full evidence separately.
 */
const dedupeMatchedPhrasesForOutput = (phrases) => {
  const list = Array.isArray(phrases) ? phrases : [];
  const seen = new Set();
  const display = [];
  for (const entry of list) {
    const phrase =
      typeof entry === "string" ? entry : entry && entry.phrase != null
        ? String(entry.phrase)
        : "";
    const key = normalizeKey(phrase);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    display.push(entry);
  }
  return {
    matchedPhrases: display,
    matchedPhrasesEvidence: list,
  };
};

/**
 * Coverage report for mandatory master phrases vs submitted search queries.
 */
const buildPhraseCoverage = ({
  categoryIds,
  submittedQueries,
  originalKeywords,
  truncated,
} = {}) => {
  const selectedIds = resolveCategoryIds(categoryIds);
  const mandatory = [];
  for (const id of selectedIds) {
    const cat = CATEGORY_BY_ID[id];
    if (!cat) continue;
    for (const kw of cat.keywords) {
      mandatory.push({ phrase: kw, categoryId: id });
    }
  }
  // Only queries actually submitted (or scheduled in the truncated plan) count
  // as searched — originalKeywords may list more than were executed.
  const submitted = uniquePreserveOrder(
    (Array.isArray(submittedQueries) && submittedQueries.length
      ? submittedQueries
      : Array.isArray(originalKeywords)
        ? originalKeywords
        : []
    ).map(String)
  );
  const submittedKeys = new Set(submitted.map(normalizeKey));
  const selected = mandatory.map((m) => m.phrase);
  const searched = mandatory
    .filter((m) => submittedKeys.has(normalizeKey(m.phrase)))
    .map((m) => m.phrase);
  const notSearched = mandatory
    .filter((m) => !submittedKeys.has(normalizeKey(m.phrase)))
    .map((m) => m.phrase);
  return {
    mandatoryPhraseCount: mandatory.length,
    selectedPhraseCount: selected.length,
    searchedPhraseCount: searched.length,
    notSearchedPhraseCount: notSearched.length,
    fullCoverage:
      mandatory.length > 0 &&
      notSearched.length === 0 &&
      truncated !== true,
    truncated: Boolean(truncated),
    selectedPhrases: selected,
    searchedPhrases: searched,
    notSearchedPhrases: notSearched,
  };
};

const matchCategoriesForKeywords = (matchedKeywords) => {
  const ids = new Set();
  for (const cat of SERVICE_CATEGORIES) {
    for (const kw of cat.keywords) {
      if (
        matchedKeywords.some((m) => normalizeKey(m) === normalizeKey(kw)) ||
        matchedKeywords.some((m) => normalizeKey(kw).includes(normalizeKey(m)))
      ) {
        ids.add(cat.id);
      }
    }
  }
  return [...ids];
};

const INTENT_OPENER_STRIP_RE =
  /^(looking for|need(?: an?)?|seeking|hiring|exploring|shortlisting|onboarding|suggest(?:ing)?|outsourcing|required)\s+/i;

const ROLE_TOKEN_RE =
  /\b(agency|agencies|freelancer|freelancers|consultant|consultants|professional|professionals|partner|partners|vendor|vendors|provider|providers|expert|experts|specialist|specialists|services?)\b/i;

/**
 * Flexible stem match so "digital marketing professional or agency"
 * still maps to Digital Marketing even when the exact library stem
 * "digital marketing agency" is not a contiguous substring.
 */
const stemMatchesContent = (hay, stem) => {
  const n = normalizeKey(stem);
  if (!n) return false;
  if (hay.includes(n)) return true;
  const words = n.split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  const core = words.filter(
    (w) => !/^(agency|agencies|services?|partner|partners|consultant|consultants)$/i.test(w)
  );
  if (!core.length || !core.every((w) => hay.includes(w))) return false;
  const stemHasRole = words.some((w) =>
    /^(agency|agencies|services?|partner|partners|consultant|consultants)$/i.test(w)
  );
  return !stemHasRole || ROLE_TOKEN_RE.test(hay);
};

/**
 * Classify service categories from post content (not only the search query).
 * Preserves all 10 categories / 140 keywords / stems — matching only.
 */
const matchCategoriesFromContent = (text, { preferredCategoryIds } = {}) => {
  const hay = normalizeKey(text);
  if (!hay) return [];
  const preferred =
    Array.isArray(preferredCategoryIds) && preferredCategoryIds.length
      ? preferredCategoryIds.filter((id) => CATEGORY_BY_ID[id])
      : null;
  const cats =
    preferred && preferred.length
      ? [
          ...SERVICE_CATEGORIES.filter((c) => preferred.includes(c.id)),
          ...SERVICE_CATEGORIES.filter((c) => !preferred.includes(c.id)),
        ]
      : SERVICE_CATEGORIES;

  const ids = [];
  const seen = new Set();
  for (const cat of cats) {
    let hit = false;
    for (const stem of cat.serviceStems || []) {
      if (stemMatchesContent(hay, stem)) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const kw of cat.keywords) {
        const nkw = normalizeKey(kw);
        if (nkw.length >= 10 && hay.includes(nkw)) {
          hit = true;
          break;
        }
        const stripped = normalizeKey(
          String(kw || "").replace(INTENT_OPENER_STRIP_RE, "")
        );
        if (stripped.length >= 10 && hay.includes(stripped)) {
          hit = true;
          break;
        }
      }
    }
    if (hit && !seen.has(cat.id)) {
      seen.add(cat.id);
      ids.push(cat.id);
    }
  }
  return ids;
};

/**
 * Merge query-keyword category matches with content-based classification.
 */
const resolveMatchedCategoryIds = (
  content,
  matchedKeywords,
  { preferredCategoryIds, existingIds } = {}
) => {
  if (Array.isArray(existingIds) && existingIds.length) {
    return existingIds.map(String).filter((id) => CATEGORY_BY_ID[id]);
  }
  const fromKeywords = matchCategoriesForKeywords(matchedKeywords || []);
  const fromContent = matchCategoriesFromContent(content || "", {
    preferredCategoryIds,
  });
  return uniquePreserveOrder([...fromKeywords, ...fromContent]).filter(
    (id) => CATEGORY_BY_ID[id]
  );
};

module.exports = {
  buildSearchQueries,
  planActorKeywordCoverage,
  resolveCategoryIds,
  resolveIntentIds,
  matchKeywordsInText,
  matchMasterPhrases,
  dedupeMatchedPhrasesForOutput,
  buildPhraseCoverage,
  phraseVariants,
  matchCategoriesForKeywords,
  matchCategoriesFromContent,
  resolveMatchedCategoryIds,
  stemMatchesContent,
  uniquePreserveOrder,
  normalizeKey,
  applyIntentTemplate,
  normalizeLeadLimitMode,
  allocateCategoryTargets,
  interleaveByCategory,
  parseKeywordList,
};
