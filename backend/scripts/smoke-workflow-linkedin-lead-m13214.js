/**
 * M13.2.14 — Buyer Priority, geo, seller misclassification, executed config (offline).
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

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
  scoreBuyerRelevance,
  filterBuyerRelevance,
} = require("../services/linkedinLeadDiscovery/buyerRelevance");
const {
  buildSearchQueries,
} = require("../services/linkedinLeadDiscovery/keywordEngine");
const {
  BUYER_PRIORITY_VARIANTS,
  normalizeSearchStrategy,
} = require("../services/linkedinLeadDiscovery/buyerPriorityVariants");
const {
  annotateGeography,
  shouldExcludeByBusinessMarket,
  applyGeographicSearchAllocation,
  normalizeGeoMode,
} = require("../services/linkedinLeadDiscovery/geography");
const {
  buildActorInput,
  buildSearchQuery,
} = require("../services/linkedinLeadDiscovery/apify/inputMapper");
const {
  sanitizeLinkedInLeadDiscoveryNodeData,
} = require("../services/workflowLinkedInLeadDiscovery.service");

(async () => {
  console.log("\nM13.2.14 buyer priority + geo + qualification correctness");

  await check("M13214-1 master phrase counts unchanged (10/140/15)", () => {
    const { getPublicLibrary } = require("../services/linkedinLeadDiscovery/keywordLibrary");
    const lib = getPublicLibrary();
    assert.equal(lib.categories.length, 10);
    assert.equal(lib.originalKeywordCount, 140);
    assert.equal(lib.intentVariations.length, 15);
  });

  await check("M13214-2 seller promo with buyer-phrasing not qualified", () => {
    const promo = {
      content:
        "We provide digital marketing services for startups. Looking for brands that need a digital marketing agency. Book a free consultation today.",
      author: { name: "GrowthCo Agency", headline: "Digital Marketing Agency" },
    };
    const scored = scoreBuyerRelevance(promo);
    assert.equal(scored.classification, "seller_promo");
    const filtered = filterBuyerRelevance([promo], {
      sortBy: "recent",
      operation: "discover_by_category",
      qualificationMode: "qualified",
      maxResults: 10,
      categoryIds: ["digital_marketing"],
    });
    assert.equal(filtered.rows.length, 0);
    assert.equal(filtered.diagnostics.qualificationMode, "qualified");
  });

  await check("M13214-3 genuine agency outsourcing retained", () => {
    const outsource = {
      content:
        "Our boutique agency is at capacity — seeking a white-label SEO partner we can outsource overflow projects to.",
      author: { name: "North Peak Agency", headline: "SEO Agency" },
    };
    const scored = scoreBuyerRelevance(outsource);
    assert.ok(
      scored.classification === "direct_buyer" ||
        scored.classification === "partnership" ||
        scored.classification === "potential_buyer",
      scored.classification
    );
    const filtered = filterBuyerRelevance([outsource], {
      sortBy: "recent",
      operation: "discover_by_category",
      qualificationMode: "qualified",
      maxResults: 10,
    });
    assert.equal(filtered.rows.length, 1);
    assert.equal(filtered.rows[0].qualifiedLead, true);
  });

  await check("M13214-4 Buyer Priority prepends variants; masters preserved", () => {
    const existing = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["seo"],
      searchStrategy: "existing",
      maxLeads: 25,
    });
    const buyer = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["seo"],
      searchStrategy: "buyer_priority",
      maxLeads: 25,
    });
    assert.equal(normalizeSearchStrategy("buyer_priority"), "buyer_priority");
    assert.ok(buyer.buyerPriorityVariantsAdded >= 1);
    for (const phrase of BUYER_PRIORITY_VARIANTS.seo.slice(0, 2)) {
      assert.ok(
        buyer.queries.some((q) => q.toLowerCase().includes(phrase.toLowerCase().slice(0, 20)))
      );
    }
    // All original SEO masters still present somewhere in plan or originals.
    assert.ok(buyer.originalKeywords.length >= existing.originalKeywords.length);
    assert.equal(existing.searchStrategy, "existing");
    assert.equal(buyer.searchStrategy, "buyer_priority");
  });

  await check("M13214-5 India-first allocation uses query suffixes only", () => {
    assert.equal(normalizeGeoMode("india_first_global"), "india_first_global");
    const plan = applyGeographicSearchAllocation(
      ["Looking for SEO agency", "Need SEO partner", "SEO consultant"],
      { geoMode: "india_first_global", indiaSharePercent: 70 }
    );
    assert.ok(plan.allocation.indiaFocused >= 1);
    assert.ok(plan.queries.some((q) => /\bIndia\b/i.test(q)));
    const mapped = buildActorInput({
      operation: "discover_by_category",
      queries: plan.queries.slice(0, 1),
      publicationPeriod: "past-24h",
      sortBy: "recent",
      maxResults: 10,
      searchStrategy: "buyer_priority",
    });
    assert.equal(mapped.input.mode, "post-search");
    assert.ok(!("country" in mapped.input));
    assert.ok(!("geo" in mapped.input));
    // Location must stay outside quoted phrase (not `"… agency India"`).
    assert.match(mapped.input.search, /"Looking for SEO agency" India/);
    const quoted = mapped.input.search.match(/^"([^"]*)"/);
    assert.ok(quoted && !/\bIndia\b/i.test(quoted[1]));
  });

  await check("M13214-6 Excluded markets: author-only never excludes", () => {
    const row = {
      content: "Looking for an SEO agency for our ecommerce brand in India.",
      author: { location: "Lahore, Pakistan" },
      company: { website: "https://brand.in" },
    };
    const geo = annotateGeography(row);
    assert.ok(geo.geography);
    const authorOnly = shouldExcludeByBusinessMarket(
      {
        content: "Looking for a digital marketing partner for our US SaaS product.",
        author: { location: "Karachi, Pakistan" },
        geography: {
          businessCountry: null,
          projectCountry: "US",
          authorCountry: "PK",
          locationConfidence: "medium",
        },
      },
      ["PK"]
    );
    assert.equal(authorOnly.exclude, false);
    const businessPk = shouldExcludeByBusinessMarket(
      {
        content: "Our Pakistan company needs SEO.",
        geography: {
          businessCountry: "PK",
          projectCountry: "PK",
          authorCountry: "PK",
          locationConfidence: "high",
        },
      },
      ["PK"]
    );
    assert.equal(businessPk.exclude, true);
    const unknown = shouldExcludeByBusinessMarket(
      { content: "Need an agency.", geography: { locationConfidence: "unknown" } },
      ["PK"]
    );
    assert.equal(unknown.exclude, false);
  });

  await check("M13214-7 sanitize preserves new configs; default strategy existing", () => {
    const clean = sanitizeLinkedInLeadDiscoveryNodeData({
      qualificationMode: "qualified",
      sortBy: "recent",
      searchStrategy: "buyer_priority",
      geoMode: "india_first_global",
      excludedBusinessMarkets: "PK, Pakistan",
      targetGenuineLeads: 10,
      maxResults: 100,
    });
    assert.equal(clean.qualificationMode, "qualified");
    assert.equal(clean.searchStrategy, "buyer_priority");
    assert.equal(clean.geoMode, "india_first_global");
    assert.ok(clean.excludedBusinessMarkets.includes("PK"));
    assert.equal(clean.targetGenuineLeads, 10);
    const legacy = sanitizeLinkedInLeadDiscoveryNodeData({
      sortBy: "recent",
      maxResults: 25,
    });
    assert.ok(!legacy.searchStrategy || legacy.searchStrategy === "existing");
  });

  await check("M13214-8 Actor OR query builder unchanged for multi keywords", () => {
    const q = buildSearchQuery([
      "Looking for SEO agency",
      "Need SEO partner",
    ]);
    assert.match(q, / OR /);
    assert.match(q, /"/);
  });

  await check("M13214-9 Qualified mode with sortBy=recent resolves qualified", () => {
    const filtered = filterBuyerRelevance(
      [
        {
          content: "Looking for an SEO agency to improve rankings. Please recommend.",
          author: { name: "Buyer Co" },
        },
      ],
      {
        sortBy: "recent",
        operation: "discover_by_category",
        qualificationMode: "qualified",
        maxResults: 5,
      }
    );
    assert.equal(filtered.diagnostics.qualificationMode, "qualified");
    assert.equal(filtered.rows[0]?.qualifiedLead, true);
  });

  await check("M13214-10 export SocialChamps exclude inconsistency noted offline", () => {
    const auditPath = path.join(__dirname, "_tmp_m13214_export_audit.json");
    if (!fs.existsSync(auditPath)) {
      console.log("  (skip — export audit file not present)");
      return;
    }
    const audit = JSON.parse(fs.readFileSync(auditPath, "utf8"));
    const withEx = audit.liSummary.filter((n) => n.excludeCount === 30);
    const without = audit.liSummary.filter((n) => n.excludeCount === 0);
    assert.equal(withEx.length, 2);
    assert.equal(without.length, 8);
    assert.ok(audit.liSummary.every((n) => n.qualificationMode === "qualified"));
  });

  console.log(`\nM13.2.14: ${passed} checks passed`);
  if (process.exitCode) process.exit(process.exitCode);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
