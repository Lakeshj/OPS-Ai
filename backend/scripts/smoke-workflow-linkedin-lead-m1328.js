/**
 * M13.2.8 — Master phrases, matchedPhrases, leadId/serial, company dedupe (offline).
 * No live Apify / Sheets writes.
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

const MANDATORY = {
  digital_marketing: 12,
  seo: 14,
  ai_visibility: 19,
  performance_marketing: 15,
  social_media_marketing: 14,
  influencer_marketing: 15,
  website_design_development: 13,
  branding_digital_pr: 12,
  b2b_lead_generation: 10,
  general_agency_outsourcing: 16,
};

(async () => {
  console.log("\nM13.2.8 Strict phrases + lead registry");

  const {
    SERVICE_CATEGORIES,
    INTENT_VARIATIONS,
    ORIGINAL_KEYWORD_COUNT,
  } = require("../services/linkedinLeadDiscovery/keywordLibrary");
  const {
    buildSearchQueries,
    matchMasterPhrases,
    buildPhraseCoverage,
    phraseVariants,
  } = require("../services/linkedinLeadDiscovery/keywordEngine");
  const { normalizeLeadItems } = require("../services/linkedinLeadDiscovery/normalize");
  const {
    filterBuyerRelevance,
  } = require("../services/linkedinLeadDiscovery/buyerRelevance");
  const { assignLeadIdentities } = require("../services/leadRegistry/assign");
  const { clearMemory } = require("../services/leadRegistry/store");
  const {
    formatMappedValue,
  } = require("../services/sheetsValueFormat");
  const {
    SOCIALCHAMPS_MANDATORY_MAPPINGS,
  } = require("../services/linkedinLeadDiscovery/outputContract");

  const masterDoc = {
    "Looking for a digital marketing agency": true,
    "Digital marketing agency required": true,
    "Need a digital marketing partner": true,
    "Seeking digital marketing services": true,
    "Digital marketing agency recommendations": true,
    "Marketing agency required": true,
    "Looking for marketing agency": true,
    "Digital marketing outsourcing": true,
    "End-to-end digital marketing": true,
    "Digital marketing support": true,
    "Agency on board": true,
    "Marketing partner required": true,
  };

  await check("M1328-1 all 140 master phrases present exactly", () => {
    assert.equal(SERVICE_CATEGORIES.length, 10);
    assert.equal(ORIGINAL_KEYWORD_COUNT, 140);
    assert.equal(INTENT_VARIATIONS.length, 15);
    for (const [id, count] of Object.entries(MANDATORY)) {
      const cat = SERVICE_CATEGORIES.find((c) => c.id === id);
      assert.ok(cat, id);
      assert.equal(cat.keywords.length, count, `${id} count`);
    }
    // Spot-check Category 1 exact wording
    const dig = SERVICE_CATEGORIES.find((c) => c.id === "digital_marketing");
    for (const phrase of Object.keys(masterDoc)) {
      assert.ok(dig.keywords.includes(phrase), `missing: ${phrase}`);
    }
  });

  await check("M1328-2 intent variations preserved (15)", () => {
    const labels = INTENT_VARIATIONS.map((i) => i.label);
    for (const need of [
      "Looking for",
      "Need",
      "Seeking",
      "Required",
      "Hiring",
      "Recommendations",
      "Suggest",
      "Exploring",
      "Shortlisting",
      "Onboarding",
      "Partner needed",
      "Agency search",
      "Outsourcing",
      "Project requirement",
      "Request for proposal",
    ]) {
      assert.ok(labels.includes(need), need);
    }
  });

  await check("M1328-3 phrase matching + article variation", () => {
    const hits = matchMasterPhrases(
      "We are looking for performance marketing agency for healthcare ads.",
      { categoryIds: ["performance_marketing"] }
    );
    assert.ok(
      hits.some((h) =>
        /Looking for performance marketing agency/i.test(h.phrase)
      )
    );
    assert.ok(phraseVariants("Looking for a SEO agency").length >= 2);
  });

  await check("M1328-4 search plan prefers originals; coverage honest", () => {
    const plan = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["digital_marketing", "seo"],
      intentExpansion: false,
      maxQueries: 10,
    });
    assert.equal(plan.originalKeywords.length, 12 + 14);
    assert.equal(plan.truncated, true);
    assert.ok(plan.queries.length <= 10);
    const coverage = buildPhraseCoverage({
      categoryIds: plan.categoryIds,
      submittedQueries: plan.queries,
      originalKeywords: plan.originalKeywords,
      truncated: plan.truncated,
    });
    assert.equal(coverage.fullCoverage, false);
    assert.ok(coverage.notSearchedPhraseCount > 0);
  });

  await check("M1328-5 normalize emits matchedPhrases + executionDate", () => {
    const items = normalizeLeadItems(
      [
        {
          content:
            "Looking for a performance marketing agency for our hospital network.",
          author: {
            name: "Ayushh Sinha",
            company: "Sankalp Multispeciality Hospital",
            headline: "Marketing Lead",
            url: "https://www.linkedin.com/in/ayushh-sinha-sanitized",
          },
          url: "https://www.linkedin.com/posts/ayushh-1",
          publishedAt: "2026-11-28T10:00:00.000Z",
          qualifiedLead: true,
          candidateOpportunity: true,
        },
      ],
      {
        provider: "fixture",
        categoryIds: ["performance_marketing"],
        executionDate: "2026-12-03T04:30:00.000Z",
      }
    );
    assert.ok(items[0].matchedPhrases.length >= 1);
    assert.equal(items[0].executionDate, "2026-12-03T04:30:00.000Z");
    assert.equal(items[0].qualifiedLead, true);
  });

  await check("M1328-6 buyer qualification rejects promos", () => {
    const rows = [
      {
        content:
          "Looking for a performance marketing agency for healthcare.",
        author: { name: "Ayushh Sinha", company: "Hospital" },
      },
      {
        content:
          "We provide performance marketing services. Book a free consultation.",
        author: { name: "Elysian Digital Services", company: "Elysian" },
      },
    ];
    const out = filterBuyerRelevance(rows, {
      sortBy: "relevant",
      operation: "discover_by_category",
      qualificationMode: "qualified",
      maxResults: 10,
    });
    assert.equal(out.rows.length, 1);
    assert.equal(out.rows[0].qualifiedLead, true);
  });

  clearMemory();
  await check("M1328-7 persistent leadId + serial across repeats", async () => {
    const base = {
      content: "Looking for SEO agency for our brand.",
      author: {
        name: "Buyer Co",
        company: "Buyer Co",
        profileUrl: "https://www.linkedin.com/company/buyer-co",
      },
      company: {
        linkedinUrl: "https://www.linkedin.com/company/buyer-co",
      },
      sourcePostUrl: "https://www.linkedin.com/posts/buyer-co-1",
      sourcePostId: "urn:li:activity:buyer1",
      matchedPhrases: [{ phrase: "Looking for SEO agency" }],
      matchedCategories: ["Search Engine Optimization (SEO)"],
      publishedAt: "2026-11-01T00:00:00.000Z",
    };
    const first = await assignLeadIdentities([base], {
      workspaceId: "ws-m1328",
      workflowId: "wf-m1328",
      dedupePolicy: "company",
    });
    assert.equal(first.items.length, 1);
    assert.ok(first.items[0].leadId);
    assert.equal(first.items[0].serialNo, 1);
    assert.equal(first.diagnostics.newLeads, 1);

    const repeat = await assignLeadIdentities(
      [
        {
          ...base,
          sourcePostUrl: "https://www.linkedin.com/posts/buyer-co-2",
          sourcePostId: "urn:li:activity:buyer2",
          publishedAt: "2026-11-15T00:00:00.000Z",
        },
      ],
      {
        workspaceId: "ws-m1328",
        workflowId: "wf-m1328",
        dedupePolicy: "company",
      }
    );
    assert.equal(repeat.items.length, 1);
    assert.equal(repeat.items[0].leadId, first.items[0].leadId);
    assert.equal(repeat.items[0].serialNo, 1);
    assert.ok(repeat.diagnostics.companyDuplicates >= 1);
  });

  await check("M1328-8 new requirement same company flagged", async () => {
    const first = await assignLeadIdentities(
      [
        {
          content: "Looking for SEO agency for organic growth.",
          author: {
            profileUrl: "https://www.linkedin.com/company/flagco",
            company: "Flag Co",
          },
          company: {
            linkedinUrl: "https://www.linkedin.com/company/flagco",
          },
          sourcePostUrl: "https://www.linkedin.com/posts/flagco-seo",
          sourcePostId: "urn:li:activity:flag1",
          matchedPhrases: [{ phrase: "Looking for SEO agency" }],
          matchedCategories: ["Search Engine Optimization (SEO)"],
        },
      ],
      {
        workspaceId: "ws-m1328b",
        workflowId: "wf-flag",
        dedupePolicy: "company",
      }
    );
    const second = await assignLeadIdentities(
      [
        {
          content:
            "Looking for website development agency for a redesign project.",
          author: {
            profileUrl: "https://www.linkedin.com/company/flagco",
            company: "Flag Co",
          },
          company: {
            linkedinUrl: "https://www.linkedin.com/company/flagco",
          },
          sourcePostUrl: "https://www.linkedin.com/posts/flagco-web",
          sourcePostId: "urn:li:activity:flag2",
          matchedPhrases: [
            { phrase: "Looking for website development agency" },
          ],
          matchedCategories: ["Website Design & Development"],
        },
      ],
      {
        workspaceId: "ws-m1328b",
        workflowId: "wf-flag",
        dedupePolicy: "company",
      }
    );
    assert.equal(second.items[0].leadId, first.items[0].leadId);
    assert.equal(second.items[0].reviewFlag, "new_requirement_same_company");
  });

  await check("M1328-9 similar names do not merge without verified identity", async () => {
    const a = await assignLeadIdentities(
      [
        {
          content: "Looking for marketing agency",
          author: { name: "Acme", company: "Acme" },
          sourcePostUrl: "https://www.linkedin.com/posts/acme-a",
          sourcePostId: "a1",
        },
      ],
      { workspaceId: "ws-names", dedupePolicy: "company" }
    );
    const b = await assignLeadIdentities(
      [
        {
          content: "Looking for marketing agency",
          author: { name: "Acme", company: "Acme" },
          sourcePostUrl: "https://www.linkedin.com/posts/acme-b",
          sourcePostId: "b1",
        },
      ],
      { workspaceId: "ws-names", dedupePolicy: "company" }
    );
    // No verified company identity → post-level fallback; distinct posts stay distinct.
    assert.notEqual(a.items[0].leadId, b.items[0].leadId);
    assert.equal(a.items[0].reviewFlag, "unresolved_company_identity");
  });

  await check("M1328-10 Execution/Post date date-only Asia/Kolkata", () => {
    const exec = formatMappedValue("2026-12-02T20:30:00.000Z", {
      valueFormat: "date_only",
      timezone: "Asia/Kolkata",
      preferSheetsSerial: true,
    });
    // 02 Dec 20:30 UTC = 03 Dec 02:00 IST — default pattern YYYY-MM-DD (M13.2.9)
    assert.equal(exec.displayText, "2026-12-03");
    assert.equal(typeof exec.value, "number");

    const post = formatMappedValue("2026-11-28T10:00:00.000Z", {
      valueFormat: "date_only",
      timezone: "Asia/Kolkata",
      preferSheetsSerial: true,
    });
    assert.equal(post.displayText, "2026-11-28");
  });

  await check("M1328-11 SocialChamps mandatory mappings (13)", () => {
    assert.equal(SOCIALCHAMPS_MANDATORY_MAPPINGS.length, 13);
    const dateMaps = SOCIALCHAMPS_MANDATORY_MAPPINGS.filter(
      (m) => m.valueFormat === "date_only"
    );
    for (const m of dateMaps) {
      assert.equal(m.datePattern, "YYYY-MM-DD", m.header);
    }
    const headers = SOCIALCHAMPS_MANDATORY_MAPPINGS.map((m) => m.header);
    for (const h of [
      "Sr. No.",
      "Unique ID",
      "Execution Date",
      "Post Date",
      "LinkedIn URL",
      "Description",
      "Company Name",
      "Personal LinkedIn Designation",
      "Company Website",
      "Email",
      "Contact Number",
      "Segmentation / Industry",
      "Phrases",
    ]) {
      assert.ok(headers.includes(h), h);
    }
  });

  await check("M1328-12 M13.2.7 company identity still exported", () => {
    const {
      companyIdentitiesMatch,
      COMPANY_FIELDS_KEY,
    } = require("../services/dataEnrichment/apifyBatch");
    assert.equal(COMPANY_FIELDS_KEY, "firmographics:v2");
    assert.equal(
      companyIdentitiesMatch(
        "https://www.linkedin.com/company/elysian-digital-services/",
        {
          linkedinUrl:
            "https://www.linkedin.com/company/digital-clicktag/",
        }
      ),
      false
    );
  });

  // Ensure fixture file for keyword doc alignment exists (optional)
  const libPath = path.join(
    __dirname,
    "../services/linkedinLeadDiscovery/keywordLibrary.js"
  );
  assert.ok(fs.existsSync(libPath));

  console.log(`\nM13.2.8: ${passed} checks passed`);
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
