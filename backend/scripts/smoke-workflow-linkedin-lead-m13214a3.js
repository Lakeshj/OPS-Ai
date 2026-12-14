/**
 * M13.2.14A.3 — Direct Keyword Search, All Retrieved Posts, Max Leads persistence (offline).
 * No billable Actor starts.
 */
const assert = require("node:assert/strict");

let passed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
};

const {
  buildSearchQueries,
  planActorKeywordCoverage,
} = require("../services/linkedinLeadDiscovery/keywordEngine");
const {
  normalizeSearchStrategy,
} = require("../services/linkedinLeadDiscovery/buyerPriorityVariants");
const {
  filterBuyerRelevance,
  normalizeQualificationMode,
} = require("../services/linkedinLeadDiscovery/buyerRelevance");
const {
  sanitizeLinkedInLeadDiscoveryNodeData,
} = require("../services/workflowLinkedInLeadDiscovery.service");
const {
  MAX_LEADS_HARD_CAP,
  clampMaxLeads,
} = require("../services/linkedinLeadDiscovery/limits");
const { getPublicLibrary } = require("../services/linkedinLeadDiscovery/keywordLibrary");
const { buildSearchQuery } = require("../services/linkedinLeadDiscovery/apify/inputMapper");

(async () => {
  console.log("\nM13.2.14A.3 simplify discovery + Max Leads");

  await check("M13214A3-1 library 10/140/15 preserved", () => {
    const lib = getPublicLibrary();
    assert.equal(lib.categories.length, 10);
    assert.equal(lib.originalKeywordCount, 140);
    assert.equal(lib.intentVariations.length, 15);
  });

  await check("M13214A3-2 normalize strategies include direct", () => {
    assert.equal(normalizeSearchStrategy("direct"), "direct");
    assert.equal(normalizeSearchStrategy("Direct Keyword Search"), "direct");
    assert.equal(normalizeSearchStrategy("buyer_priority"), "buyer_priority");
    assert.equal(normalizeSearchStrategy("existing"), "existing");
  });

  await check("M13214A3-3 Direct DM plan is 13 configured keywords not 70", () => {
    const plan = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["digital_marketing"],
      additionalKeywords: ["Looking for digital marketing"],
      searchStrategy: "direct",
      intentExpansion: true,
      intentIds: "all",
      geoMode: "india_first_global",
      maxLeads: 100,
    });
    assert.equal(plan.searchStrategy, "direct");
    assert.equal(plan.geoMode, "global");
    assert.equal(plan.intentIds.length, 0);
    assert.equal(plan.buyerPriorityVariantsAdded, 0);
    assert.equal(plan.queryCount, 13);
    assert.ok(plan.queryCount < 40);
    assert.ok(
      plan.queries.every((q) => !String(q).includes("\u001e")),
      "no geo suffixes"
    );
  });

  await check("M13214A3-4 Actor caps 4 and 8 cover all 13 keywords", () => {
    const plan = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["digital_marketing"],
      additionalKeywords: ["Looking for digital marketing"],
      searchStrategy: "direct",
      maxLeads: 100,
    });
    const c4 = planActorKeywordCoverage({
      queries: plan.queries,
      configuredKeywords: plan.originalKeywords,
      searchStrategy: "direct",
      maxActorRequests: 4,
    });
    const c8 = planActorKeywordCoverage({
      queries: plan.queries,
      configuredKeywords: plan.originalKeywords,
      searchStrategy: "direct",
      maxActorRequests: 8,
    });
    assert.equal(c4.configuredKeywordCount, 13);
    assert.equal(c4.plannedActorStarts, 3);
    assert.equal(c4.actorStartsUnderCap, 3);
    assert.equal(c4.unsearchedKeywordCount, 0);
    assert.equal(c8.unsearchedKeywordCount, 0);
    assert.ok(c4.actorSearches[0].search.includes(" OR "));
    // Supported syntax: quoted phrases OR'd — no invented operators.
    for (const part of String(c4.actorSearches[0].search).split(/\s+OR\s+/i)) {
      assert.ok(/^".+"$/.test(part.trim()) || !/\s/.test(part.trim()));
    }
    console.log(
      "    cap4 searches:",
      c4.actorSearches.map((s) => s.search)
    );
  });

  await check("M13214A3-5 All Retrieved Posts keeps recruitment metadata", () => {
    assert.equal(normalizeQualificationMode("all", "recent"), "all");
    const row = {
      content:
        "Hiring Content Creator freelance part-time. Send CV and resume for interview.",
      author: { name: "Hiring Manager" },
    };
    const allMode = filterBuyerRelevance([row], {
      operation: "discover_by_category",
      qualificationMode: "all",
      sortBy: "recent",
      categoryIds: ["digital_marketing"],
      maxResults: 10,
    });
    assert.equal(allMode.rows.length, 1);
    assert.equal(allMode.diagnostics.relevanceRejection, "disabled_all_retrieved_posts");
    assert.equal(allMode.rows[0]._relevance.classification, "recruitment");

    const qualified = filterBuyerRelevance([row], {
      operation: "discover_by_category",
      qualificationMode: "qualified",
      sortBy: "recent",
      categoryIds: ["digital_marketing"],
      maxResults: 10,
    });
    assert.equal(qualified.rows.length, 0);
  });

  await check("M13214A3-6 Max Leads sanitize persistence matrix", () => {
    const cases = [100, 500, 1000, 5000, 10000, 25000];
    for (const entered of cases) {
      const saved = sanitizeLinkedInLeadDiscoveryNodeData({
        maxResults: entered,
        searchStrategy: "direct",
        qualificationMode: "all",
      });
      assert.equal(saved.maxResults, entered, `entered ${entered}`);
      assert.equal(clampMaxLeads(entered), entered);
    }
    const over = sanitizeLinkedInLeadDiscoveryNodeData({ maxResults: 30000 });
    assert.equal(over.maxResults, MAX_LEADS_HARD_CAP);
    assert.equal(MAX_LEADS_HARD_CAP, 25000);
  });

  await check("M13214A3-7 sanitize does not rewrite legacy strategy/qualification", () => {
    const legacy = sanitizeLinkedInLeadDiscoveryNodeData({
      maxResults: 100,
      qualificationMode: "qualified",
      searchStrategy: "buyer_priority",
      geoMode: "india_first_global",
      intentExpansion: true,
    });
    assert.equal(legacy.qualificationMode, "qualified");
    assert.equal(legacy.searchStrategy, "buyer_priority");
    assert.equal(legacy.geoMode, "india_first_global");
    assert.equal(legacy.intentExpansion, true);
    assert.equal(legacy.maxResults, 100);

    const unset = sanitizeLinkedInLeadDiscoveryNodeData({
      maxResults: 25,
    });
    assert.equal(unset.maxResults, 25);
    assert.equal(unset.searchStrategy, undefined);
    assert.equal(unset.qualificationMode, undefined);
  });

  await check("M13214A3-8 empty exclusions stay empty", () => {
    const clean = sanitizeLinkedInLeadDiscoveryNodeData({
      excludeKeywords: [],
      excludeMatchMode: "phrase",
    });
    assert.deepEqual(clean.excludeKeywords, []);
  });

  await check("M13214A3-9 Existing + Buyer Priority still expand when selected", () => {
    const buyer = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["digital_marketing"],
      searchStrategy: "buyer_priority",
      intentExpansion: false,
      geoMode: "global",
      maxLeads: 100,
    });
    assert.ok(buyer.queryCount >= 12);
    assert.ok(buyer.buyerPriorityVariantsAdded > 0);
    const existing = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["digital_marketing"],
      searchStrategy: "existing",
      intentExpansion: false,
      maxLeads: 100,
    });
    assert.equal(existing.queryCount, 12);
  });

  await check("M13214A3-10 buildSearchQuery OR syntax for direct batch", () => {
    const search = buildSearchQuery([
      "Looking for a digital marketing agency",
      "Digital marketing agency required",
      "Need a digital marketing partner",
    ]);
    assert.equal(
      search,
      '"Looking for a digital marketing agency" OR "Digital marketing agency required" OR "Need a digital marketing partner"'
    );
  });

  console.log(`\nM13.2.14A.3 checks passed: ${passed}`);
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
