/**
 * M13.2.14A — Stabilization offline regressions (no live Apify / Sheets / AI).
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
  annotateGeography,
  shouldExcludeByBusinessMarket,
  reevaluateMarketEligibility,
  applyGeographicSearchAllocation,
  normalizeCountryCode,
} = require("../services/linkedinLeadDiscovery/geography");
const {
  annotateDuplicateRequirementSuspects,
  annotateRelevanceObservation,
} = require("../services/linkedinLeadDiscovery/relevanceObservation");
const {
  buildSearchQueries,
} = require("../services/linkedinLeadDiscovery/keywordEngine");
const {
  normalizeSearchStrategy,
  BUYER_PRIORITY_VARIANTS,
} = require("../services/linkedinLeadDiscovery/buyerPriorityVariants");
const {
  buildActorInput,
  buildSearchQuery,
} = require("../services/linkedinLeadDiscovery/apify/inputMapper");
const {
  SOCIALCHAMPS_MANDATORY_MAPPINGS,
  LEGACY_COMPAT_PATHS,
} = require("../services/linkedinLeadDiscovery/outputContract");
const {
  allocateSheetDisplaySerials,
  _resetMemoryForTests: resetSheetSeq,
} = require("../services/sheetSequence/store");
const {
  reserveApifyBudget,
  reconcileApifyBudget,
  _resetMemoryForTests: resetBudget,
} = require("../services/providerBudget/apifySharedBudget");
const {
  sanitizeLinkedInLeadDiscoveryNodeData,
} = require("../services/workflowLinkedInLeadDiscovery.service");

const fixturePath = path.join(
  __dirname,
  "fixtures",
  "m13214a-digital-marketing-rows.json"
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));

const classifyBucket = (scored) => {
  const c = String(scored.classification || "");
  if (
    c === "direct_buyer" ||
    c === "outsourcing_buyer" ||
    c === "recruitment" ||
    c === "partnership"
  ) {
    return "genuine";
  }
  if (c === "potential_buyer" || c === "indirect_buyer") {
    return "potential";
  }
  return "irrelevant";
};

(async () => {
  console.log("\nM13.2.14A core lead discovery stabilization");

  await check("M13214A-1 master library 10/140/15 preserved", () => {
    const { getPublicLibrary } = require("../services/linkedinLeadDiscovery/keywordLibrary");
    const lib = getPublicLibrary();
    assert.equal(lib.categories.length, 10);
    assert.equal(lib.originalKeywordCount, 140);
    assert.equal(lib.intentVariations.length, 15);
    // Buyer-priority variants are additive per category (not the same as the 15 intents).
    const variantCount = Object.values(BUYER_PRIORITY_VARIANTS).reduce(
      (n, list) => n + (Array.isArray(list) ? list.length : 0),
      0
    );
    assert.ok(variantCount >= 15);
    assert.equal(Object.keys(BUYER_PRIORITY_VARIANTS).length, 10);
  });

  await check("M13214A-2 production rows 14-27 classification", () => {
    const summary = { genuine: 0, potential: 0, irrelevant: 0 };
    for (const row of fixture.rows) {
      const scored = scoreBuyerRelevance(row);
      const bucket = classifyBucket(scored);
      summary[bucket] += 1;
      if (row.expectedClass === "genuine") {
        assert.notEqual(
          bucket,
          "irrelevant",
          `${row.fixtureId} must remain accessible as genuine/potential, got ${scored.classification}`
        );
      } else if (row.expectedClass === "irrelevant") {
        assert.equal(
          bucket,
          "irrelevant",
          `${row.fixtureId} should be irrelevant, got ${scored.classification}`
        );
      }
    }
    assert.ok(summary.genuine >= 3, `expected ≥3 genuine signals, got ${summary.genuine}`);
    assert.ok(summary.irrelevant >= 10, `expected ≥10 irrelevant, got ${summary.irrelevant}`);
  });

  await check("M13214A-3 qualified mode drops seller promos from output", () => {
    const rows = fixture.rows.filter((r) => r.expectedClass === "irrelevant");
    const filtered = filterBuyerRelevance(rows, {
      sortBy: "recent",
      operation: "discover_by_category",
      qualificationMode: "qualified",
      maxResults: 50,
      categoryIds: ["digital_marketing"],
    });
    assert.equal(filtered.rows.length, 0);
    assert.equal(filtered.diagnostics.qualificationMode, "qualified");
  });

  await check("M13214A-4 prior genuine fixtures retained", () => {
    for (const row of fixture.priorGenuineFixtures) {
      const scored = scoreBuyerRelevance(row);
      const bucket = classifyBucket(scored);
      if (row.expectedClass === "potential") {
        assert.ok(
          bucket === "potential" || bucket === "genuine",
          `${row.fixtureId} lost: ${scored.classification}`
        );
      } else {
        assert.notEqual(
          bucket,
          "irrelevant",
          `${row.fixtureId} lost: ${scored.classification}`
        );
      }
    }
  });

  await check("M13214A-5 PK author-only is review, not hard exclude", () => {
    // Author location alone — no company/project market evidence.
    const row = {
      content: "Looking for a digital marketing agency for our India launch.",
      author: {
        name: "Remote Author",
        location: "Lahore, Punjab, Pakistan",
      },
      company: { name: "Unknown Buyer Co" },
    };
    const annotated = { ...row, ...annotateGeography(row) };
    assert.equal(annotated.geography.authorCountry, "PK");
    assert.notEqual(annotated.geography.businessCountry, "PK");
    const decision = shouldExcludeByBusinessMarket(annotated, ["PK", "Pakistan"]);
    assert.equal(decision.exclude, false);
    assert.equal(decision.reviewRequired, true);
    assert.ok(String(decision.reason).includes("author_excluded"));
  });

  await check("M13214A-6 post-enrich PK company hard-excludes sales eligibility", () => {
    const row = fixture.rows.find((r) => r.fixtureId === "dm-21");
    assert.equal(normalizeCountryCode("Pakistan"), "PK");
    assert.equal(normalizeCountryCode("PK"), "PK");
    const re = reevaluateMarketEligibility(row, ["Pakistan"]);
    assert.equal(re.marketExclusion.exclude, true);
    assert.equal(re.marketExclusion.stage, "post_enrichment");
    assert.ok(String(re.marketExclusion.reason).includes("excluded_business_market"));
  });

  await check("M13214A-7 dm-21/22 flagged duplicate requirement (One Lead Per Post keep)", () => {
    const pair = fixture.rows.filter((r) =>
      ["dm-21", "dm-22"].includes(r.fixtureId)
    );
    const annotated = annotateDuplicateRequirementSuspects(
      annotateRelevanceObservation(pair)
    );
    assert.equal(annotated[0].duplicateRequirementSuspect, false);
    assert.equal(annotated[1].duplicateRequirementSuspect, true);
    assert.notEqual(annotated[0].sourcePostUrl, annotated[1].sourcePostUrl);
  });

  await check("M13214A-8 India-first allocation changes search planning", () => {
    const queries = [
      "Looking for a digital marketing agency",
      "Seeking a digital marketing partner",
      "Need SEO agency",
      "RFP marketing",
    ];
    const allocated = applyGeographicSearchAllocation(queries, {
      geoMode: "india_first_global",
      indiaSharePercent: 70,
    });
    assert.ok(allocated.allocation.indiaFocused >= 2);
    assert.ok(allocated.queries.some((q) => /\bIndia\b/i.test(q)));
    assert.ok(allocated.queries.some((q) => !/\bIndia\b/i.test(q)));
  });

  await check("M13214A-9 Buyer Priority changes Actor query batching (batchSize 1)", () => {
    assert.equal(normalizeSearchStrategy("buyer_priority"), "buyer_priority");
    const plan = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["digital_marketing"],
      searchStrategy: "buyer_priority",
      intentExpansion: true,
      maxLeads: 100,
      balanceCategories: true,
    });
    assert.ok(plan.queries.length >= 15);
    const single = buildActorInput({
      operation: "discover_by_category",
      queries: [plan.queries[0]],
      maxResults: 10,
      publicationPeriod: "past-24h",
      sortBy: "recent",
      searchStrategy: "buyer_priority",
    });
    assert.ok(single.input.search);
    assert.equal(single.input.postedLimit, "24h");
    const orBatch = buildSearchQuery(
      ["Looking for a digital marketing agency", "Need SEO"],
      { preferIntentFirst: true }
    );
    assert.ok(orBatch.includes(" OR "));
  });

  await check("M13214A-10 sheet display serial independent per tab", async () => {
    resetSheetSeq();
    const a = await allocateSheetDisplaySerials({
      workspaceId: "ws-test",
      spreadsheetId: "ss-1",
      sheet: "Digital Marketing",
      count: 3,
    });
    const b = await allocateSheetDisplaySerials({
      workspaceId: "ws-test",
      spreadsheetId: "ss-1",
      sheet: "SEO",
      count: 2,
    });
    const a2 = await allocateSheetDisplaySerials({
      workspaceId: "ws-test",
      spreadsheetId: "ss-1",
      sheet: "Digital Marketing",
      count: 1,
    });
    assert.equal(a.first, 1);
    assert.equal(b.first, 1);
    assert.equal(a2.first, 4);
  });

  await check("M13214A-11 shared budget reservation + reconcile (memory)", async () => {
    resetBudget();
    const r1 = await reserveApifyBudget({
      workspaceId: "ws-b",
      credentialId: "cred-1",
      workflowRunId: "run-1",
      amountUsd: 0.5,
      availableUsd: 1,
    });
    assert.equal(r1.ok, true);
    const r2 = await reserveApifyBudget({
      workspaceId: "ws-b",
      credentialId: "cred-1",
      workflowRunId: "run-2",
      amountUsd: 0.6,
      availableUsd: 1,
    });
    assert.equal(r2.ok, false);
    await reconcileApifyBudget({
      reservationId: r1.reservationId,
      consumedUsd: 0.2,
      release: true,
    });
    const r3 = await reserveApifyBudget({
      workspaceId: "ws-b",
      credentialId: "cred-1",
      amountUsd: 0.6,
      availableUsd: 1,
    });
    assert.equal(r3.ok, true);
  });

  await check("M13214A-12 recommended Sr. No. path is sheetDisplaySerial", () => {
    const sr = SOCIALCHAMPS_MANDATORY_MAPPINGS.find((m) => m.header === "Sr. No.");
    assert.equal(sr.path, "sheetDisplaySerial");
    assert.ok(LEGACY_COMPAT_PATHS.includes("serialNo"));
    assert.ok(LEGACY_COMPAT_PATHS.includes("sheetDisplaySerial"));
  });

  await check("M13214A-13 extended window default disabled in sanitize", () => {
    const clean = sanitizeLinkedInLeadDiscoveryNodeData({
      categoryIds: ["digital_marketing"],
      maxResults: 100,
      targetGenuineLeads: 10,
    });
    assert.notEqual(clean.enableExtendedPublicationWindow, true);
    assert.equal(clean.targetGenuineLeads, 10);
  });

  await check("M13214A-14 empty Phrases acceptable without inventing matches", () => {
    const scored = scoreBuyerRelevance({
      content:
        "We need help managing Google Ads and admissions campaigns for our college this year.",
      author: { name: "College Ops" },
    });
    assert.ok(
      scored.classification === "direct_buyer" ||
        scored.classification === "potential_buyer",
      `unexpected ${scored.classification}`
    );
    // Matched phrases are attribution-only — absence must not invent values.
    assert.equal(scored.matchedPhrases, undefined);
  });

  await check("M13214A-15 unknown market retained", () => {
    const row = {
      content: "Looking for a digital marketing agency for our SaaS product.",
      author: { name: "Unknown Loc", location: "" },
    };
    const decision = shouldExcludeByBusinessMarket(
      { ...row, ...annotateGeography(row) },
      ["PK"]
    );
    assert.equal(decision.exclude, false);
  });

  console.log(`\nM13.2.14A checks passed: ${passed}`);
})();
