/**
 * M13.2.8A — Multi keyword inputs, leadLimitMode, balanced category allocation.
 * Offline only — no live Apify.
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

(async () => {
  console.log("\nM13.2.8A multi-keywords + lead limit modes");

  const { parseKeywordList } = require("../services/linkedinLeadDiscovery/keywordList");
  const {
    buildSearchQueries,
    allocateCategoryTargets,
    normalizeLeadLimitMode,
  } = require("../services/linkedinLeadDiscovery/keywordEngine");
  const {
    applyExcludeKeywords,
  } = require("../services/linkedinLeadDiscovery/excludeKeywords");
  const {
    sanitizeLinkedInLeadDiscoveryNodeData,
  } = require("../services/workflowLinkedInLeadDiscovery.service");
  const { assignLeadIdentities } = require("../services/leadRegistry/assign");
  const { clearMemory } = require("../services/leadRegistry/store");
  const {
    ORIGINAL_KEYWORD_COUNT,
  } = require("../services/linkedinLeadDiscovery/keywordLibrary");

  await check("M1328A-1 previous Max Leads behaviour documented", () => {
    // Historical behaviour (pre-8A): single global maxResults (1–100) shared
    // across ALL query batches as remainingItemBudget; first keyword batches
    // (early categories) could exhaust the budget; final output sliced to
    // maxResults after buyer filter — NOT per-category.
    assert.equal(typeof allocateCategoryTargets, "function");
    assert.equal(normalizeLeadLimitMode("total"), "total");
    assert.equal(normalizeLeadLimitMode("per_category"), "per_category");
  });

  await check("M1328A-2 comma / pipe / newline / mixed separators", () => {
    const mixed = parseKeywordList(
      "Looking for marketing agency, Need SEO expert | Marketing partner required\nAgency required"
    );
    assert.deepEqual(mixed, [
      "Looking for marketing agency",
      "Need SEO expert",
      "Marketing partner required",
      "Agency required",
    ]);
  });

  await check("M1328A-3 empty + case-insensitive dedupe", () => {
    const list = parseKeywordList(
      "Need SEO expert,, need seo expert | ,\nLooking for SEO agency"
    );
    assert.deepEqual(list, ["Need SEO expert", "Looking for SEO agency"]);
  });

  await check("M1328A-4 array + embedded separators preserved as multi", () => {
    const list = parseKeywordList([
      "Looking for marketing agency",
      "Need SEO expert | Marketing partner required",
    ]);
    assert.equal(list.length, 3);
  });

  await check("M1328A-5 exclude precedence multi keywords", () => {
    const items = [
      {
        json: {
          content: "Looking for SEO agency for our brand",
          author: { name: "Buyer" },
        },
      },
      {
        json: {
          content: "Hiring employees for our SEO team. Job vacancy open.",
          author: { name: "HR" },
        },
      },
      {
        json: {
          content: "We are offering services — book a call",
          author: { name: "Seller" },
        },
      },
    ];
    const out = applyExcludeKeywords(items, {
      excludeKeywords: "Hiring employees, Job vacancy | Offering services",
      excludeMatchMode: "contains",
    });
    assert.equal(out.excludeKeywords.length, 3);
    assert.equal(out.items.length, 1);
    assert.equal(out.excludedCount, 2);
  });

  await check("M1328A-6 sanitize legacy string → array", () => {
    const cleaned = sanitizeLinkedInLeadDiscoveryNodeData({
      operation: "discover_by_category",
      additionalKeywords:
        "Looking for marketing agency, Need SEO expert | Partner needed",
      excludeKeywords: "Hiring employees\nJob vacancy",
      maxResults: 50,
      leadLimitMode: "total",
      categoryIds: ["seo", "digital_marketing"],
    });
    assert.ok(Array.isArray(cleaned.additionalKeywords));
    assert.equal(cleaned.additionalKeywords.length, 3);
    assert.equal(cleaned.excludeKeywords.length, 2);
    assert.equal(cleaned.leadLimitMode, "total");
  });

  await check("M1328A-7 total mode 50 / 10 categories → ~5 each", () => {
    const ids = [
      "digital_marketing",
      "seo",
      "ai_visibility",
      "performance_marketing",
      "social_media_marketing",
      "influencer_marketing",
      "website_design_development",
      "branding_digital_pr",
      "b2b_lead_generation",
      "general_agency_outsourcing",
    ];
    const plan = allocateCategoryTargets({
      maxLeads: 50,
      categoryIds: ids,
      leadLimitMode: "total",
    });
    assert.equal(plan.effectiveMaxOutput, 50);
    assert.equal(plan.selectedCategoryCount, 10);
    const values = Object.values(plan.categorySearchTargets);
    assert.equal(values.reduce((a, b) => a + b, 0), 50);
    assert.ok(values.every((v) => v === 5));
    assert.equal(plan.completeCategoryCoverage, true);
  });

  await check("M1328A-8 per_category 50 × 10 → potential 500", () => {
    const ids = [
      "digital_marketing",
      "seo",
      "ai_visibility",
      "performance_marketing",
      "social_media_marketing",
      "influencer_marketing",
      "website_design_development",
      "branding_digital_pr",
      "b2b_lead_generation",
      "general_agency_outsourcing",
    ];
    const plan = allocateCategoryTargets({
      maxLeads: 50,
      categoryIds: ids,
      leadLimitMode: "per_category",
    });
    assert.equal(plan.potentialMaxOutput, 500);
    assert.equal(plan.effectiveMaxOutput, 500);
    assert.ok(
      Object.values(plan.categorySearchTargets).every((v) => v === 50)
    );
  });

  await check("M1328A-9 total mode uneven + incomplete coverage", () => {
    const plan = allocateCategoryTargets({
      maxLeads: 3,
      categoryIds: ["seo", "digital_marketing", "ai_visibility", "performance_marketing"],
      leadLimitMode: "total",
    });
    assert.equal(plan.completeCategoryCoverage, false);
    assert.equal(
      Object.values(plan.categorySearchTargets).filter((v) => v > 0).length,
      3
    );
  });

  await check("M1328A-10 interleaved queries across categories", () => {
    const plan = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["digital_marketing", "seo"],
      intentExpansion: false,
      maxLeads: 50,
      leadLimitMode: "total",
      balanceCategories: true,
      maxQueries: 40,
    });
    assert.ok(plan.queryCategoryIds.length === plan.queries.length);
    const firstHalf = plan.queryCategoryIds.slice(0, 10);
    assert.ok(firstHalf.includes("digital_marketing"));
    assert.ok(firstHalf.includes("seo"));
    assert.equal(plan.leadLimit.effectiveMaxOutput, 50);
  });

  await check("M1328A-11 additional keywords supplement masters", () => {
    const plan = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["seo"],
      additionalKeywords: "Custom phrase one | Custom phrase two",
      intentExpansion: false,
      maxLeads: 10,
      leadLimitMode: "total",
    });
    assert.equal(plan.additionalKeywordCount, 2);
    assert.ok(plan.originalKeywords.includes("Looking for SEO agency"));
    assert.ok(plan.queries.some((q) => /Custom phrase one/i.test(q)));
    assert.equal(ORIGINAL_KEYWORD_COUNT, 140);
  });

  clearMemory();
  await check("M1328A-12 registry serial stable on retry / company dedupe", async () => {
    const row = {
      content: "Looking for SEO agency",
      author: {
        profileUrl: "https://www.linkedin.com/company/limitco",
        company: "Limit Co",
      },
      company: { linkedinUrl: "https://www.linkedin.com/company/limitco" },
      sourcePostUrl: "https://www.linkedin.com/posts/limitco-1",
      sourcePostId: "limit-1",
      matchedCategories: ["Search Engine Optimization (SEO)"],
      matchedPhrases: [{ phrase: "Looking for SEO agency" }],
    };
    const a = await assignLeadIdentities([row], {
      workspaceId: "ws-8a",
      workflowId: "wf-8a",
      dedupePolicy: "company",
    });
    const b = await assignLeadIdentities(
      [
        {
          ...row,
          sourcePostUrl: "https://www.linkedin.com/posts/limitco-2",
          sourcePostId: "limit-2",
          publishedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      {
        workspaceId: "ws-8a",
        workflowId: "wf-8a",
        dedupePolicy: "company",
      }
    );
    assert.equal(a.items[0].serialNo, b.items[0].serialNo);
    assert.equal(a.items[0].leadId, b.items[0].leadId);
  });

  await check("M1328A-13 five categories total 50", () => {
    const ids = [
      "seo",
      "digital_marketing",
      "performance_marketing",
      "social_media_marketing",
      "b2b_lead_generation",
    ];
    const plan = allocateCategoryTargets({
      maxLeads: 50,
      categoryIds: ids,
      leadLimitMode: "total",
    });
    assert.equal(plan.effectiveMaxOutput, 50);
    assert.deepEqual(
      Object.values(plan.categorySearchTargets).sort((a, b) => a - b),
      [10, 10, 10, 10, 10]
    );
  });

  console.log(`\nM13.2.8A: ${passed} checks passed`);
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
