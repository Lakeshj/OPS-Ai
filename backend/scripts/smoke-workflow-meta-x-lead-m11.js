/**
 * M11 + M12 — Meta / X Lead Discovery (offline).
 * Fixtures only. Does not call live Apify.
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

const root = path.join(__dirname, "../..");
const fe = (...parts) => path.join(root, "frontend", ...parts);

const buyerPost = (id, extra = {}) => ({
  id,
  url: `https://example.com/p/${id}`,
  text: "Looking for an SEO agency this quarter. Need a partner for outsourcing.",
  time: new Date().toISOString(),
  user: { name: "Buyer Co", url: "https://example.com/u/buyer" },
  likesCount: 4,
  commentsCount: 1,
  _fixture: true,
  ...extra,
});

const sellerPost = (id) => ({
  id,
  url: `https://example.com/p/${id}`,
  text: "We provide SEO services. Book a free consultation. Our agency specializes in rankings.",
  time: new Date().toISOString(),
  user: { name: "Seller Agency" },
  likesCount: 12,
  _fixture: true,
});

(async () => {
  console.log("\nM11+M12 Meta / X Lead Discovery");

  const lib = require("../services/linkedinLeadDiscovery/keywordLibrary");
  const { qualifyId } = require("../services/leadDiscovery/normalize");
  const meta = require("../services/workflowMetaLeadDiscovery.service");
  const x = require("../services/workflowXLeadDiscovery.service");
  const { handlers } = require("../services/workflowNodes.service");
  const { ALLOWED_NODE_TYPES } = (() => {
    const src = fs.readFileSync(
      path.join(__dirname, "../modules/workflows/workflows.service.js"),
      "utf8"
    );
    return {
      ALLOWED_NODE_TYPES: src,
    };
  })();

  await check("M11-1 Library still 10/140/15", () => {
    assert.equal(lib.SERVICE_CATEGORIES.length, 10);
    assert.equal(lib.ORIGINAL_KEYWORD_COUNT, 140);
    assert.equal(lib.INTENT_VARIATIONS.length, 15);
  });

  await check("M11-2 Registration + Lead Generation category", () => {
    const types = fs.readFileSync(fe("src/modules/workflows/types.ts"), "utf8");
    assert.match(types, /metaLeadDiscovery/);
    assert.match(types, /xLeadDiscovery/);
    const contract = fs.readFileSync(fe("src/modules/workflows/nodeContract.ts"), "utf8");
    assert.match(contract, /type: "metaLeadDiscovery"/);
    assert.match(contract, /type: "xLeadDiscovery"/);
    assert.match(contract, /category: "Lead Generation"/);
    const library = JSON.parse(
      fs.readFileSync(fe("src/modules/workflows/nodeLibrary.json"), "utf8")
    );
    assert.ok(library.categories.includes("Lead Generation"));
    const li = library.nodes.find((n) => n.engineType === "linkedinLeadDiscovery");
    const m = library.nodes.find((n) => n.engineType === "metaLeadDiscovery");
    const tw = library.nodes.find((n) => n.engineType === "xLeadDiscovery");
    assert.equal(li.category, "Lead Generation");
    assert.equal(li.engineType, "linkedinLeadDiscovery");
    assert.equal(m.category, "Lead Generation");
    assert.equal(tw.category, "Lead Generation");
    const ig = library.nodes.find((n) => n.engineType === "instagram");
    const ads = library.nodes.find((n) => n.engineType === "metaAds");
    const page = library.nodes.find((n) => n.engineType === "facebookPage");
    assert.equal(ig.category, "Marketing");
    assert.equal(ads.category, "Marketing");
    assert.equal(page.category, "Marketing");
    assert.match(ALLOWED_NODE_TYPES, /"metaLeadDiscovery"/);
    assert.match(ALLOWED_NODE_TYPES, /"xLeadDiscovery"/);
    assert.equal(typeof handlers.metaLeadDiscovery, "function");
    assert.equal(typeof handlers.xLeadDiscovery, "function");
    assert.equal(typeof handlers.linkedinLeadDiscovery, "function");
  });

  await check("M11-3 Graph public search is gated", () => {
    const cap = meta.getCapability({
      provider: "official_graph",
      operation: "discover_by_category",
      platform: "facebook",
    });
    assert.equal(cap.supported, false);
    assert.equal(cap.code, "META_LEAD_GRAPH_SEARCH_UNSUPPORTED");
  });

  await check("M11-4 Live without fixture throws META_LEAD_LIVE_REQUIRED", async () => {
    await assert.rejects(
      () =>
        meta.executeMetaLeadDiscoveryNode(
          {
            type: "metaLeadDiscovery",
            data: {
              operation: "discover_by_category",
              categoryIds: ["seo"],
              dataProvider: "apify",
            },
          },
          {}
        ),
      (err) => err.code === "META_LEAD_LIVE_REQUIRED"
    );
  });

  await check("M11-5 Official Graph execute throws", async () => {
    await assert.rejects(
      () =>
        meta.executeMetaLeadDiscoveryNode(
          {
            type: "metaLeadDiscovery",
            data: {
              operation: "discover_by_category",
              categoryIds: ["seo"],
              dataProvider: "official_graph",
            },
          },
          { fixtureItems: { facebook: [buyerPost("1")] } }
        ),
      (err) => err.code === "META_LEAD_GRAPH_SEARCH_UNSUPPORTED"
    );
  });

  await check("M11-6 Sanitize strips secrets", () => {
    const out = meta.sanitizeMetaLeadDiscoveryNodeData({
      operation: "search_posts",
      cookie: "session=abc",
      apiToken: "secret",
      customKeywords: [" seo "],
    });
    assert.equal(out.cookie, undefined);
    assert.equal(out.apiToken, undefined);
    assert.deepEqual(out.customKeywords, ["seo"]);
  });

  await check("M11-7 Fixture Facebook: buyer filter + exclude + qualified id", async () => {
    const result = await meta.executeMetaLeadDiscoveryNode(
      {
        type: "metaLeadDiscovery",
        data: {
          operation: "discover_by_category",
          categoryIds: ["seo"],
          excludeKeywords: ["spambrand"],
          dataProvider: "apify",
          metaPlatform: "facebook",
          maxResults: 25,
          publicationPeriod: "any",
        },
      },
      {
        fixtureItems: {
          facebook: [
            buyerPost("fb1"),
            sellerPost("fb2"),
            {
              ...buyerPost("fb3"),
              text: "Looking for an SEO agency spambrand",
            },
            buyerPost("fb1"),
          ],
        },
      }
    );
    const ids = result.items.map((i) => i.json.sourcePostId);
    assert.ok(ids.includes("facebook:fb1"));
    assert.ok(!ids.includes("facebook:fb2"), "seller promo excluded");
    assert.ok(!ids.includes("facebook:fb3"), "exclude keyword removed");
    assert.equal(ids.filter((id) => id === "facebook:fb1").length, 1);
    const row = result.items.find((i) => i.json.sourcePostId === "facebook:fb1").json;
    assert.equal(row._meta.provider, "meta_lead_discovery");
    assert.equal(row.candidateOpportunity, true);
    assert.equal(row.qualifiedLead, false);
    assert.equal(row.sourcePlatform, "facebook");
    assert.ok(row.content);
    assert.ok(row.author?.name);
  });

  await check("M11-8 Instagram hashtag path + both platforms", async () => {
    const result = await meta.executeMetaLeadDiscoveryNode(
      {
        type: "metaLeadDiscovery",
        data: {
          operation: "discover_by_custom_keywords",
          customKeywords: ["looking for seo agency"],
          dataProvider: "apify",
          metaPlatform: "both",
          publicationPeriod: "any",
        },
      },
      {
        fixtureItems: {
          facebook: [buyerPost("same")],
          instagram: [
            {
              id: "same",
              shortCode: "abc",
              url: "https://www.instagram.com/p/abc/",
              caption: "Looking for an SEO agency to outsource ranking work",
              timestamp: new Date().toISOString(),
              ownerUsername: "buyerig",
              likesCount: 3,
              _fixture: true,
            },
          ],
        },
      }
    );
    const ids = result.items.map((i) => i.json.sourcePostId).sort();
    assert.ok(ids.includes("facebook:same"));
    assert.ok(ids.includes("instagram:same"), `instagram missing, got ${ids.join(",")}`);
    assert.equal(ids.length, 2);
    assert.equal(qualifyId("facebook", "same"), "facebook:same");
    assert.equal(qualifyId("instagram", "same"), "instagram:same");
  });

  await check("M11-9 No dummy live results / no LinkedIn executor", async () => {
    const before = Object.keys(require.cache).filter((k) =>
      k.replace(/\\/g, "/").endsWith("workflowLinkedInLeadDiscovery.service.js")
    );
    await meta.executeMetaLeadDiscoveryNode(
      {
        type: "metaLeadDiscovery",
        data: {
          operation: "search_posts",
          customKeywords: ["seo agency required"],
          dataProvider: "apify",
          metaPlatform: "facebook",
          publicationPeriod: "any",
        },
      },
      { fixtureItems: { facebook: [buyerPost("s1")] } }
    );
    const after = Object.keys(require.cache).filter((k) =>
      k.replace(/\\/g, "/").endsWith("workflowLinkedInLeadDiscovery.service.js")
    );
    assert.equal(after.length, before.length);
    const src = fs.readFileSync(
      path.join(__dirname, "../services/workflowMetaLeadDiscovery.service.js"),
      "utf8"
    );
    assert.doesNotMatch(src, /executeLinkedInLeadDiscoveryNode/);
    assert.match(src, /apify\/facebook-search-scraper/);
    assert.match(src, /apify\/instagram-hashtag-scraper/);
  });

  await check("M12-1 Official X API gated", () => {
    const cap = x.getCapability({ provider: "official_x", operation: "search_posts" });
    assert.equal(cap.supported, false);
    assert.equal(cap.code, "X_LEAD_OFFICIAL_API_NOT_CONFIGURED");
  });

  await check("M12-2 Live without fixture throws X_LEAD_LIVE_REQUIRED", async () => {
    await assert.rejects(
      () =>
        x.executeXLeadDiscoveryNode(
          {
            type: "xLeadDiscovery",
            data: {
              operation: "discover_by_category",
              categoryIds: ["seo"],
              dataProvider: "apify",
            },
          },
          {}
        ),
      (err) => err.code === "X_LEAD_LIVE_REQUIRED"
    );
  });

  await check("M12-3 Fixture tweets + buyer filter + x: id", async () => {
    const result = await x.executeXLeadDiscoveryNode(
      {
        type: "xLeadDiscovery",
        data: {
          operation: "discover_by_category",
          categoryIds: ["seo"],
          dataProvider: "apify",
          publicationPeriod: "any",
        },
      },
      {
        fixtureItems: [
          {
            id: "tw1",
            url: "https://x.com/i/web/status/tw1",
            fullText: "Looking for an SEO agency. Need a freelancer this month.",
            createdAt: new Date().toISOString(),
            author: { name: "Ops Buyer", userName: "opsbuyer" },
            likeCount: 2,
            _fixture: true,
          },
          {
            id: "tw2",
            fullText: "We provide SEO. Hire us today. Book a free consultation.",
            createdAt: new Date().toISOString(),
            author: { name: "Promo" },
            _fixture: true,
          },
        ],
      }
    );
    const ids = result.items.map((i) => i.json.sourcePostId);
    assert.deepEqual(ids, ["x:tw1"]);
    assert.equal(result.items[0].json._meta.provider, "x_lead_discovery");
    assert.equal(result.items[0].json.sourcePlatform, "x");
  });

  await check("M12-4 Isolation from Meta and LinkedIn executors", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../services/workflowXLeadDiscovery.service.js"),
      "utf8"
    );
    assert.doesNotMatch(src, /executeMetaLeadDiscoveryNode/);
    assert.doesNotMatch(src, /executeLinkedInLeadDiscoveryNode/);
    assert.match(src, /apidojo\/tweet-scraper/);
  });

  await check("M11-10 Catalog + routes + Copy Results wiring", () => {
    const catalog = meta.getMetaLeadDiscoveryCatalog();
    assert.equal(catalog.library.categoryCount, 10);
    assert.equal(catalog.library.originalKeywordCount, 140);
    assert.equal(catalog.providers.find((p) => p.id === "official_graph").supported, false);
    const xCat = x.getXLeadDiscoveryCatalog();
    assert.equal(xCat.providers.find((p) => p.id === "official_x").supported, false);
    const routes = fs.readFileSync(
      path.join(__dirname, "../modules/workflows/workflows.routes.js"),
      "utf8"
    );
    assert.match(routes, /meta-lead-discovery\/catalog/);
    assert.match(routes, /x-lead-discovery\/catalog/);
    assert.match(routes, /lead-discovery\/apify-usage/);
    const copy = fs.readFileSync(
      fe("src/modules/workflows/leadDiscoveryCopyResults.ts"),
      "utf8"
    );
    assert.match(copy, /Meta Lead Discovery Results/);
    assert.match(copy, /X Lead Discovery Results/);
    assert.doesNotMatch(copy, /JSON\.stringify\(value/);
    const sidebar = fs.readFileSync(
      fe("src/components/workflows/WorkflowResultsSidebar.tsx"),
      "utf8"
    );
    assert.match(sidebar, /shouldCopyLeadDiscoveryHumanReadable/);
    assert.match(sidebar, /LeadDiscoveryOutputPreview/);
    const fields = fs.readFileSync(
      fe("src/components/workflows/params/LeadDiscoveryFields.tsx"),
      "utf8"
    );
    assert.match(fields, /Additional include keywords/);
    assert.match(fields, /Exclude keywords/);
    assert.match(fields, /allowedTypes=\{\["apify"\]\}/);
    assert.match(fields, /Expand with 15 intent variations/);
    assert.match(fields, /Publication date/);
  });

  await check("M11-11 Google Sheets match keys stay platform-qualified", () => {
    const sheets = fs.readFileSync(
      path.join(__dirname, "../services/workflowGoogleNodes.service.js"),
      "utf8"
    );
    assert.doesNotMatch(sheets, /meta_lead_discovery|x_lead_discovery/);
    assert.match(sheets, /appendOrUpdateRows/);
    const a = qualifyId("facebook", "111");
    const b = qualifyId("instagram", "111");
    const c = qualifyId("x", "111");
    assert.equal(new Set([a, b, c]).size, 3);
  });

  await check("M11-12 LinkedIn executor file not rewritten by M11", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../services/workflowLinkedInLeadDiscovery.service.js"),
      "utf8"
    );
    assert.match(src, /executeLinkedInLeadDiscoveryNode/);
    assert.doesNotMatch(src, /metaLeadDiscovery/);
    assert.doesNotMatch(src, /xLeadDiscovery/);
  });

  console.log(`\nM11+M12 checks passed: ${passed}`);
  console.log(process.exitCode ? "M11+M12 FAIL" : "M11+M12 PASS (offline)");
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
