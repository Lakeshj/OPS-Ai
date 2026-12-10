/**
 * M13.2.14A.2 — Geo search effectiveness, recruitment precision, enrichment spend (offline).
 * No billable Actors / sheet writes / paid AI.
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
  scoreBuyerRelevance,
  filterBuyerRelevance,
} = require("../services/linkedinLeadDiscovery/buyerRelevance");
const {
  buildSearchQueries,
} = require("../services/linkedinLeadDiscovery/keywordEngine");
const {
  applyGeographicSearchAllocation,
  splitGeoLocationSuffix,
  stripGeoLocationSuffix,
} = require("../services/linkedinLeadDiscovery/geography");
const {
  buildActorInput,
  buildSearchQuery,
} = require("../services/linkedinLeadDiscovery/apify/inputMapper");
const { chunkQueries } = require("../services/linkedinLeadDiscovery/nativeCollection/queryBatcher");
const {
  shouldSkipPaidEnrichment,
} = require("../services/dataEnrichment/execute");
const {
  createApifyLookupSession,
  isCompanyMissMarker,
} = require("../services/dataEnrichment/apifyBatch");
const { clearCache } = require("../services/dataEnrichment/cache");

(async () => {
  console.log("\nM13.2.14A.2 discovery regression corrections");

  await check("M13214A2-1 library 10/140/15 preserved", () => {
    const { getPublicLibrary } = require("../services/linkedinLeadDiscovery/keywordLibrary");
    const lib = getPublicLibrary();
    assert.equal(lib.categories.length, 10);
    assert.equal(lib.originalKeywordCount, 140);
    assert.equal(lib.intentVariations.length, 15);
  });

  await check("M13214A2-2 India geo stays outside quoted Actor search", () => {
    const plan = applyGeographicSearchAllocation(
      ["Looking for a digital marketing agency", "Need SEO partner"],
      { geoMode: "india_first_global", indiaSharePercent: 100 }
    );
    const first = plan.queries[0];
    assert.ok(first.includes("\u001e") || /\bIndia\b/.test(first));
    assert.equal(stripGeoLocationSuffix(first), "Looking for a digital marketing agency");
    assert.equal(splitGeoLocationSuffix(first).location, "India");
    const search = buildSearchQuery(plan.queries);
    assert.match(search, /"Looking for a digital marketing agency" India/);
    assert.ok(
      !/"Looking for a digital marketing agency India"/.test(search),
      search
    );
    const mapped = buildActorInput({
      operation: "discover_by_category",
      queries: plan.queries,
      maxResults: 40,
      publicationPeriod: "past-week",
      sortBy: "recent",
    });
    for (const part of String(mapped.input.search).split(/\s+OR\s+/i)) {
      const m = part.trim().match(/^"([^"]*)"(?:\s+(\S+))?$/);
      assert.ok(m, `unexpected search part: ${part}`);
      assert.ok(
        !/\bIndia\b/i.test(m[1]),
        `India must not sit inside quoted phrase: ${m[1]}`
      );
      assert.equal(m[2], "India");
    }
  });

  await check("M13214A2-3 freelance Content Creator hiring is recruitment", () => {
    const row = {
      content:
        "Hiring Content Creator and Administrative Assistant for individual freelance/part-time employment. Please send your resume/CV. Interview process starts next week.",
    };
    const scored = scoreBuyerRelevance(row, {
      categoryIds: ["digital_marketing"],
    });
    assert.equal(scored.classification, "recruitment");
    const filtered = filterBuyerRelevance([row], {
      operation: "discover_by_category",
      qualificationMode: "qualified",
      sortBy: "relevant",
      categoryIds: ["digital_marketing"],
      maxResults: 10,
    });
    assert.equal(filtered.rows.length, 0);
    assert.ok(filtered.diagnostics.recruitmentExcluded >= 1);
  });

  await check("M13214A2-4 hiring marketing team without employment signals still buyer when agency seek", () => {
    const row = {
      content:
        "Looking for an agency / freelancer we can hire for our marketing team overflow — outsourcing SEO and paid ads.",
    };
    const scored = scoreBuyerRelevance(row, {
      categoryIds: ["digital_marketing"],
    });
    assert.ok(
      scored.classification === "direct_buyer" ||
        scored.classification === "partnership" ||
        scored.classification === "potential_buyer",
      scored.classification
    );
    const filtered = filterBuyerRelevance([row], {
      operation: "discover_by_category",
      qualificationMode: "qualified",
      sortBy: "relevant",
      maxResults: 10,
    });
    assert.equal(filtered.rows.length, 1);
    assert.equal(filtered.rows[0].qualifiedLead, true);
  });

  await check("M13214A2-5 board announcement alone is not accepted", () => {
    const row = {
      content:
        "Honoured to share that I am becoming a board member at the Tłı̨chǫ Community Services Agency Board.",
    };
    const filtered = filterBuyerRelevance([row], {
      operation: "discover_by_category",
      qualificationMode: "qualified",
      sortBy: "relevant",
      categoryIds: ["digital_marketing"],
      maxResults: 10,
    });
    assert.equal(filtered.rows.length, 0);
  });

  await check("M13214A2-6 prior genuine fixtures retained", () => {
    const fixtures = [
      {
        content:
          "Our boutique agency is at capacity — seeking a white-label SEO partner we can outsource overflow projects to.",
      },
      {
        content:
          "Can anyone recommend a digital marketing agency? We need SEO and paid ads support for our ecommerce store.",
      },
    ];
    for (const row of fixtures) {
      const filtered = filterBuyerRelevance([row], {
        operation: "discover_by_category",
        qualificationMode: "qualified",
        sortBy: "relevant",
        categoryIds: ["digital_marketing", "seo"],
        maxResults: 5,
      });
      assert.equal(filtered.rows.length, 1, row.content.slice(0, 60));
      assert.equal(filtered.rows[0].qualifiedLead, true);
    }
  });

  await check("M13214A2-7 buyer_priority OR groups still small", () => {
    const plan = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["digital_marketing"],
      searchStrategy: "buyer_priority",
      intentExpansion: true,
      geoMode: "india_first_global",
      maxLeads: 100,
    });
    assert.equal(plan.queryCount, 70);
    const grouped = chunkQueries(plan.queries, 3);
    assert.ok(grouped.batchCount < plan.queries.length);
    const firstSearch = buildSearchQuery(grouped.batches[0].queries);
    for (const part of String(firstSearch).split(/\s+OR\s+/i)) {
      const m = part.trim().match(/^"([^"]*)"(?:\s+(\S+))?$/);
      if (!m) continue;
      assert.ok(
        !/\bIndia\b/i.test(m[1]),
        `India inside quotes: ${m[1]}`
      );
    }
    // Small Actor caps must still see both India-focused and global phrases.
    const { GEO_LOC_SEP } = require("../services/linkedinLeadDiscovery/geography");
    const first4 = grouped.batches.slice(0, 4);
    const hasIndia = first4.some((b) =>
      b.queries.some((q) => String(q).includes(GEO_LOC_SEP))
    );
    const hasGlobal = first4.some((b) =>
      b.queries.some((q) => !String(q).includes(GEO_LOC_SEP))
    );
    assert.equal(hasIndia, true);
    assert.equal(hasGlobal, true);
    assert.equal(plan.geoAllocation.interleaved, true);
  });

  await check("M13214A2-8 skip paid enrichment for recruitment / excluded", () => {
    assert.equal(
      shouldSkipPaidEnrichment({
        salesOutputEligible: false,
        content: "x",
      }),
      true
    );
    assert.equal(
      shouldSkipPaidEnrichment({
        _relevance: { classification: "recruitment" },
      }),
      true
    );
    assert.equal(
      shouldSkipPaidEnrichment({
        qualifiedLead: true,
        content: "Looking for a digital marketing agency",
      }),
      false
    );
    assert.equal(
      shouldSkipPaidEnrichment({
        qualifiedLead: false,
        candidateOpportunity: true,
        content: "potential buyer uncertain",
      }),
      false
    );
  });

  await check("M13214A2-9 company FAILED miss cooldown skips second Actor", async () => {
    clearCache();
    let starts = 0;
    const fetchImpl = async (url, opts) => {
      const u = String(url);
      if (u.includes("/runs") && opts?.method === "POST") {
        starts += 1;
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () =>
            JSON.stringify({ data: { id: `run-co-${starts}`, status: "RUNNING" } }),
        };
      }
      if (u.includes("/actor-runs/")) {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () =>
            JSON.stringify({
              data: {
                id: "run-co",
                status: "FAILED",
                statusMessage: "No companies extracted.",
                defaultDatasetId: null,
              },
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => JSON.stringify({ items: [] }),
      };
    };
    const session = createApifyLookupSession({
      credential: { secret: { apiToken: "tok" } },
      workspaceId: null, // memory cache path
      allowLive: true,
      fetchImpl,
    });
    const key = "https://www.linkedin.com/company/buyer-co";
    const first = await session.prefetchCompanies([key]);
    assert.ok(first.actorRuns >= 1);
    assert.equal(starts, 1);
    const second = createApifyLookupSession({
      credential: { secret: { apiToken: "tok" } },
      workspaceId: null,
      allowLive: true,
      fetchImpl,
    });
    const again = await second.prefetchCompanies([key]);
    assert.equal(again.actorRuns, 0, "cooldown must prevent second company Actor");
    assert.equal(starts, 1);
    const got = await second.getCompany(key);
    assert.equal(got, null);
  });

  console.log(`\nM13.2.14A.2 checks passed: ${passed}`);
  try {
    const { pool } = require("../config/database");
    await pool.end();
  } catch {
    /* ignore */
  }
  process.exit(process.exitCode || 0);
})();
