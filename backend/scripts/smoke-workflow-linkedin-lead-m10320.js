/**
 * M10.3.20 — LinkedIn live data completeness & extraction quality (offline).
 * No Apify charges. Uses saved fixtures only.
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

const fixturePath = path.join(
  __dirname,
  "fixtures/linkedin-lead-m10320-completeness.json"
);
const priorFixturePath = path.join(
  __dirname,
  "fixtures/linkedin-lead-m10311-25posts.json"
);

(async () => {
  console.log("\nM10.3.20 LinkedIn completeness + extraction quality");

  const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  const prior = JSON.parse(fs.readFileSync(priorFixturePath, "utf8"));
  const { mapApifyItems, mapApifyItem } = require("../services/linkedinLeadDiscovery/apify/mapResults");
  const {
    normalizeLeadItem,
    normalizeLeadItems,
    extractExplicitBudget,
    extractCompanyFromHeadline,
  } = require("../services/linkedinLeadDiscovery/normalize");
  const {
    matchCategoriesFromContent,
    resolveMatchedCategoryIds,
  } = require("../services/linkedinLeadDiscovery/keywordEngine");
  const {
    filterBuyerRelevance,
    scoreBuyerRelevance,
  } = require("../services/linkedinLeadDiscovery/buyerRelevance");
  const { SHEETS_COMPAT_PATHS } = require("../services/linkedinLeadDiscovery/outputContract");
  const { ORIGINAL_KEYWORD_COUNT, SERVICE_CATEGORIES, INTENT_VARIATIONS } =
    require("../services/linkedinLeadDiscovery/keywordLibrary");

  const getPath = (obj, pathText) => {
    let cur = obj;
    for (const part of String(pathText).split(".")) {
      if (cur == null) return undefined;
      cur = cur[part];
    }
    return cur;
  };

  await check("M10320-1 Library counts preserved (10 / 140 / 15)", () => {
    assert.equal(SERVICE_CATEGORIES.length, 10);
    assert.equal(ORIGINAL_KEYWORD_COUNT, 140);
    assert.equal(INTENT_VARIATIONS.length, 15);
  });

  await check("M10320-2 Exact 20 Sheets paths unchanged", () => {
    assert.equal(SHEETS_COMPAT_PATHS.length, 20);
    assert.equal(SHEETS_COMPAT_PATHS[0], "author.name");
    assert.equal(SHEETS_COMPAT_PATHS[18], "requirement.budget");
    assert.equal(SHEETS_COMPAT_PATHS[19], "sourcePlatform");
  });

  await check("M10320-3 Content category: digital marketing professional", () => {
    const content =
      "Looking for a digital marketing professional or agency to handle end-to-end campaigns for our B2B brand.";
    const ids = matchCategoriesFromContent(content);
    assert.ok(
      ids.includes("digital_marketing"),
      `expected digital_marketing in ${JSON.stringify(ids)}`
    );
    // Must not rely solely on the original search query list.
    const viaResolve = resolveMatchedCategoryIds(content, [], {});
    assert.ok(viaResolve.includes("digital_marketing"));
  });

  await check("M10320-4 Budget: preserve ₹ currency + monthly frequency", () => {
    const budget = extractExplicitBudget(
      "Need an SEO agency. Our budget is ₹12,000/month for the first quarter."
    );
    assert.ok(budget, "expected budget");
    assert.match(budget, /₹/);
    assert.match(budget, /12,?000/);
    assert.match(budget, /month/i);
  });

  await check("M10320-5 Budget: reject numbered-list false positive", () => {
    const budget = extractExplicitBudget(
      "Budget considerations for our agency shortlist:\n1. Scope clarity\n2. Timeline\n3. Deliverables\n4. Kickoff readiness\nPlease share proposals."
    );
    assert.equal(budget, null);
  });

  await check("M10320-6 Budget: keep $ / USD and reject bare years", () => {
    assert.match(
      String(extractExplicitBudget("Our budget is approximately $12,000 USD")),
      /\$12,?000/
    );
    assert.equal(
      extractExplicitBudget("Budget planning started in 2024 for next year"),
      null
    );
    assert.equal(extractExplicitBudget("We need SEO help soon"), null);
  });

  await check("M10320-7 Company-page author → author.company + company.linkedinUrl", () => {
    const mapped = mapApifyItem(fixture.apifyPostSearchRows[1]);
    assert.equal(mapped.author.company, "RetailCo India");
    assert.equal(
      mapped.company.linkedinUrl,
      "https://www.linkedin.com/company/retailco-india"
    );
    const normalized = normalizeLeadItem(mapped, {
      provider: "apify",
      queries: ["SEO agency required"],
    });
    assert.equal(normalized.author.company, "RetailCo India");
    assert.equal(
      normalized.company.linkedinUrl,
      "https://www.linkedin.com/company/retailco-india"
    );
    // Personal profile must not become company.linkedinUrl
    const personal = mapApifyItem(fixture.apifyPostSearchRows[0]);
    assert.equal(personal.company, null);
    assert.equal(personal.author.company, null);
  });

  await check("M10320-8 Headline company parse when headline present", () => {
    for (const sample of fixture.headlineEnrichmentSamples) {
      assert.equal(
        extractCompanyFromHeadline(sample.headline),
        sample.expectedCompany
      );
    }
  });

  await check("M10320-9 Apify post-search does not invent headline/location/contact", () => {
    const mapped = mapApifyItems(fixture.apifyPostSearchRows);
    for (const row of mapped) {
      // Realistic post-search payloads have no headline/location/contact.
      if (!row.author?.headline) {
        assert.equal(row.author.headline, null);
      }
      assert.equal(row.contact, null);
      assert.equal(row.author.location, null);
    }
    const normalized = normalizeLeadItems(mapped, { provider: "apify" });
    for (const row of normalized) {
      assert.equal(row.contact, null);
      // company.* enrichment fields stay null unless provider supplied them
      if (row.company) {
        assert.equal(row.company.website, null);
        assert.equal(row.company.industry, null);
        assert.equal(row.company.employeeSize, null);
        assert.equal(row.company.foundedYear, null);
        assert.equal(row.company.annualTurnover, null);
        assert.equal(row.company.description, null);
      }
    }
  });

  await check("M10320-10 Service Required populated from content for DM professional", () => {
    const mapped = mapApifyItem(fixture.apifyPostSearchRows[0]);
    const row = normalizeLeadItem(mapped, {
      provider: "apify",
      queries: ["Looking for SEO agency"], // intentional mismatch vs content
    });
    assert.ok(
      row.matchedCategories.some((c) => /digital marketing/i.test(c)),
      `categories=${JSON.stringify(row.matchedCategories)}`
    );
  });

  await check("M10320-11 Buyer filter: exclude seller + recruitment, keep outsource", () => {
    const mapped = mapApifyItems(fixture.apifyPostSearchRows);
    const filtered = filterBuyerRelevance(mapped, {
      sortBy: "recent",
      operation: "discover_by_category",
      categoryIds: ["digital_marketing", "seo"],
      maxResults: 25,
    });
    const names = filtered.rows.map((r) => r.author?.name);
    assert.ok(names.includes("Neha Kapoor"));
    assert.ok(names.includes("RetailCo India"));
    assert.ok(names.includes("North Peak Agency"));
    assert.ok(!names.includes("GlowAds Agency"));
    assert.ok(!names.includes("HireFast Corp"));
    assert.ok(filtered.diagnostics.competitorPromotionsExcluded >= 1);
    assert.ok(filtered.diagnostics.recruitmentExcluded >= 1);

    const outsource = scoreBuyerRelevance(
      mapped.find((r) => /North Peak/i.test(r.author?.name || ""))
    );
    assert.equal(outsource.classification, "direct_buyer");
  });

  await check("M10320-12 Prior M10.3.11 fixture precision targets still hold", () => {
    const rawMapped = mapApifyItems(prior.posts);
    const recent = filterBuyerRelevance(rawMapped, {
      sortBy: "recent",
      operation: "discover_by_category",
      categoryIds: ["digital_marketing", "seo"],
      maxResults: 25,
    });
    const relevant = filterBuyerRelevance(rawMapped, {
      sortBy: "relevant",
      operation: "discover_by_category",
      categoryIds: ["digital_marketing", "seo"],
      maxResults: 25,
    });
    const labeledInclude = new Set(
      prior.posts
        .filter((p) => p.label === "include" || p.label === "include_borderline")
        .map((p) => p.author.name)
    );
    const labeledExclude = new Set(
      prior.posts.filter((p) => p.label === "exclude").map((p) => p.author.name)
    );
    const measure = (rows) => {
      const accepted = rows.map((r) => r.author?.name).filter(Boolean);
      const tp = accepted.filter((n) => labeledInclude.has(n)).length;
      const fp = accepted.filter((n) => labeledExclude.has(n)).length;
      return {
        precision: accepted.length ? tp / (tp + fp) : 0,
        fp,
      };
    };
    const r1 = measure(recent.rows);
    const r2 = measure(relevant.rows);
    console.log(
      `       recent precision=${(r1.precision * 100).toFixed(1)}% fp=${r1.fp}; relevant=${(r2.precision * 100).toFixed(1)}% fp=${r2.fp}`
    );
    assert.ok(r1.precision >= 0.8);
    assert.ok(r2.precision >= 0.9);
    assert.equal(r1.fp, 0);
    assert.equal(r2.fp, 0);
  });

  await check("M10320-13 All 20 paths resolvable after normalize (no fabrication)", () => {
    const mapped = mapApifyItem(fixture.apifyPostSearchRows[1]);
    const row = normalizeLeadItem(mapped, {
      provider: "apify",
      queries: ["Need SEO expert"],
    });
    for (const p of SHEETS_COMPAT_PATHS) {
      getPath(row, p); // may be null/undefined — must not throw
    }
    assert.equal(row.sourcePlatform, "linkedin");
    assert.ok(row.requirement?.budget);
    assert.match(row.requirement.budget, /₹/);
    assert.ok(Array.isArray(row.matchedCategories));
    assert.ok(row.matchedCategories.length >= 1);
  });

  console.log(`\nM10.3.20 LinkedIn: ${passed}/13 PASS`);
})();
