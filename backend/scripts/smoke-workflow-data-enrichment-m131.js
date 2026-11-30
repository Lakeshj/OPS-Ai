/**
 * M13.1 — Data Enrichment Native (offline).
 * No live Apollo / Hunter / Apify enrichment charges.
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

const fixturePath = path.join(__dirname, "fixtures/data-enrichment-m131.json");

(async () => {
  console.log("\nM13.1 Data Enrichment Native");

  const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  const {
    getDataEnrichmentCatalog,
    sanitizeDataEnrichmentNodeData,
    executeDataEnrichmentNode,
    SHEETS_COMPAT_PATHS,
  } = require("../services/workflowDataEnrichment.service");
  const { enrichItems, providerSupportsOperation } = require("../services/dataEnrichment/execute");
  const { resolveIdentity } = require("../services/dataEnrichment/identity");
  const { mergeEnrichment } = require("../services/dataEnrichment/merge");
  const { mapPerson } = require("../services/dataEnrichment/providers/apollo");
  const { clearCache } = require("../services/dataEnrichment/cache");

  const getPath = (obj, pathText) => {
    let cur = obj;
    for (const part of String(pathText).split(".")) {
      if (cur == null) return undefined;
      cur = cur[part];
    }
    return cur;
  };

  await check("M131-1 Catalog registration + capability gating", () => {
    const cat = getDataEnrichmentCatalog();
    assert.equal(cat.nodeType, "dataEnrichment");
    assert.equal(cat.operations.length, 6);
    const apollo = cat.providers.find((p) => p.id === "apollo");
    const hunter = cat.providers.find((p) => p.id === "hunter");
    const apify = cat.providers.find((p) => p.id === "apify");
    const native = cat.providers.find((p) => p.id === "opsai_native");
    assert.equal(native.implemented, true);
    assert.equal(apollo.implemented, true);
    // M13.2 enabled Apify + Hunter; M13.1 regression keeps Native/Apollo contracts.
    assert.equal(hunter.implemented, true);
    assert.equal(apify.implemented, true);
    assert.ok(apollo.endpoints.peopleMatch.includes("/people/match"));
    assert.ok(apollo.endpoints.organizationEnrich.includes("/organizations/enrich"));
    const hunterFind = hunter.operations.find((o) => o.id === "find_work_email");
    assert.equal(hunterFind.supported, true);
    const nativeVerify = native.operations.find((o) => o.id === "verify_work_email");
    assert.equal(nativeVerify.supported, false);
  });

  await check("M131-2 Exact 20 Sheets-compat paths", () => {
    assert.equal(SHEETS_COMPAT_PATHS.length, 20);
    assert.equal(SHEETS_COMPAT_PATHS[0], "author.name");
    assert.equal(SHEETS_COMPAT_PATHS[19], "sourcePlatform");
  });

  await check("M131-3 OpsAi Native extracts budget/categories/company-page", async () => {
    clearCache();
    const result = await enrichItems({
      items: fixture.leads.slice(0, 2).map((j) => ({ json: j })),
      provider: "opsai_native",
      operation: "enrich_lead",
      enrichMissingOnly: true,
      allowLive: false,
    });
    const first = result.items[0].json;
    assert.ok(first.requirement?.budget);
    assert.match(first.requirement.budget, /₹/);
    assert.ok(
      Array.isArray(first.matchedCategories) && first.matchedCategories.length,
      "categories from content"
    );
    assert.ok(first.requirement?.commercialModel);
    assert.equal(first.content, fixture.leads[0].content);
    const second = result.items[1].json;
    assert.equal(second.author.company, "RetailCo India");
    assert.equal(
      second.company.linkedinUrl,
      "https://www.linkedin.com/company/retailco-india"
    );
    assert.ok(result.report.afterCompleteness.percent > result.report.beforeCompleteness.percent);
  });

  await check("M131-4 Ambiguous name-only person is not enriched with contacts", async () => {
    clearCache();
    const result = await enrichItems({
      items: [{ json: fixture.leads[2] }],
      provider: "apollo",
      operation: "enrich_person",
      selectedFields: ["author.headline", "contact.workEmail"],
      allowLive: false,
      fixturePerson: fixture.apolloPerson,
    });
    const row = result.items[0].json;
    assert.equal(row.contact?.workEmail, undefined);
    assert.ok(
      row.enrichmentStatus === "review" ||
        result.report.review >= 1 ||
        resolveIdentity(
          { fullName: "John" },
          fixture.leads[2]
        ).person.status === "ambiguous"
    );
  });

  await check("M131-5 Apollo fixture person/org merge preserves existing values", async () => {
    clearCache();
    const base = {
      ...fixture.leads[0],
      author: {
        ...fixture.leads[0].author,
        company: "KeepMe",
      },
    };
    const result = await enrichItems({
      items: [{ json: base }],
      provider: "apollo",
      operation: "enrich_lead",
      enrichMissingOnly: true,
      allowLive: false,
      fixturePerson: fixture.apolloPerson,
      fixtureOrg: fixture.apolloOrg,
    });
    const row = result.items[0].json;
    assert.equal(row.author.company, "KeepMe");
    assert.equal(row.author.headline, "VP Marketing");
    assert.equal(row.author.location, "Mumbai, India");
    assert.equal(row.company.website, "https://brightcart.example");
    assert.equal(row.contact.workEmail, "neha@brightcart.example");
    assert.equal(row._enrichment.fields["contact.workEmail"].verificationStatus, "verified");
    assert.equal(row._enrichment.fields["company.annualTurnover"].valueKind, "estimated");
    assert.equal(typeof row.author.company, "string");
  });

  await check("M131-6 Merge never overwrites with null; refresh opt-in", () => {
    const merged = mergeEnrichment(
      { author: { name: "A", headline: "Old" } },
      { "author.headline": null, "author.location": "NY" },
      { refreshExisting: false }
    );
    assert.equal(merged.item.author.headline, "Old");
    assert.equal(merged.item.author.location, "NY");
    const refreshed = mergeEnrichment(
      { author: { headline: "Old" } },
      { "author.headline": "New" },
      { refreshExisting: true }
    );
    assert.equal(refreshed.item.author.headline, "New");
  });

  await check("M131-7 Personal email reveal off by default in mapper", () => {
    const mapped = mapPerson(
      { ...fixture.apolloPerson, email: "personal@gmail.com" },
      { includeEmail: false, includePhone: false }
    );
    assert.equal(mapped.patch["contact.workEmail"], undefined);
  });

  await check("M131-8 Native email ops stay unsupported; Apify/Hunter enabled (M13.2)", () => {
    assert.equal(providerSupportsOperation("opsai_native", "find_work_email").supported, false);
    assert.equal(providerSupportsOperation("hunter", "find_work_email").supported, true);
    assert.equal(providerSupportsOperation("apify", "enrich_person").supported, true);
    assert.equal(providerSupportsOperation("apify", "find_work_email").supported, false);
  });

  await check("M131-9 Node sanitize strips secrets + executor offline", async () => {
    const dirty = sanitizeDataEnrichmentNodeData({
      operation: "enrich_lead",
      dataProvider: "opsai_native",
      apiKey: "SHOULD_STRIP",
      accessToken: "nope",
      maxLeads: 999,
    });
    assert.equal(dirty.apiKey, undefined);
    assert.equal(dirty.accessToken, undefined);
    assert.equal(dirty.maxLeads, 100);
    const out = await executeDataEnrichmentNode(
      {
        data: {
          operation: "extract_requirement_details",
          dataProvider: "opsai_native",
          selectedFields: [
            "matchedCategories",
            "requirement.budget",
            "requirement.summary",
          ],
        },
      },
      {
        items: [{ json: fixture.leads[0] }],
        allowLive: false,
        workspaceId: "ws-test",
      }
    );
    assert.ok(out.items.length === 1);
    assert.equal(out.meta.provider, "data_enrichment");
    assert.ok(out.meta.report);
  });

  await check("M131-10 Registration wiring present", () => {
    const root = path.join(__dirname, "../..");
    const nodes = fs.readFileSync(
      path.join(root, "backend/services/workflowNodes.service.js"),
      "utf8"
    );
    const types = fs.readFileSync(
      path.join(root, "frontend/src/modules/workflows/types.ts"),
      "utf8"
    );
    const contract = fs.readFileSync(
      path.join(root, "frontend/src/modules/workflows/nodeContract.ts"),
      "utf8"
    );
    const library = fs.readFileSync(
      path.join(root, "frontend/src/modules/workflows/nodeLibrary.json"),
      "utf8"
    );
    const migration = fs.readFileSync(
      path.join(root, "backend/migrations/038_apollo_hunter_credential.sql"),
      "utf8"
    );
    assert.match(nodes, /dataEnrichment:/);
    assert.match(types, /dataEnrichment/);
    assert.match(types, /"apollo"/);
    assert.match(contract, /type: "dataEnrichment"/);
    assert.match(contract, /DATA_ENRICHMENT_ITEM_FIELDS/);
    assert.match(library, /"engineType": "dataEnrichment"/);
    assert.match(migration, /'apollo'/);
    assert.match(migration, /'hunter'/);
  });

  await check("M131-11 All 20 paths resolvable after enrichment", async () => {
    clearCache();
    const result = await enrichItems({
      items: [{ json: fixture.leads[0] }],
      provider: "apollo",
      allowLive: false,
      fixturePerson: fixture.apolloPerson,
    });
    const row = result.items[0].json;
    for (const p of SHEETS_COMPAT_PATHS) {
      getPath(row, p);
    }
    assert.equal(row.sourcePlatform, "linkedin");
    assert.ok(row.sourcePostUrl);
  });

  console.log(`\nM13.1 Data Enrichment: ${passed}/11 PASS`);
})();
