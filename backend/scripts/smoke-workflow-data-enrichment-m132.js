/**
 * M13.2 — Apify + Hunter Data Enrichment (offline).
 * No live Apify / Hunter billable requests.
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

const fixturePath = path.join(__dirname, "fixtures/data-enrichment-m132.json");

(async () => {
  console.log("\nM13.2 Data Enrichment — Apify & Hunter");

  const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  const {
    getDataEnrichmentCatalog,
    sanitizeDataEnrichmentNodeData,
    executeDataEnrichmentNode,
    SHEETS_COMPAT_PATHS,
  } = require("../services/workflowDataEnrichment.service");
  const { enrichItems, providerSupportsOperation } = require("../services/dataEnrichment/execute");
  const { fieldCapability } = require("../services/dataEnrichment/fieldCapabilities");
  const {
    mapProfile,
    mapCompany,
    pickCurrentCompany,
    estimateProfileCharge,
    PROFILE_ACTOR,
    COMPANY_ACTOR,
  } = require("../services/dataEnrichment/providers/apify");
  const { mapFinderResult } = require("../services/dataEnrichment/providers/hunter");
  const { clearCache } = require("../services/dataEnrichment/cache");

  await check("M132-1 Catalog enables Apify + Hunter", () => {
    const cat = getDataEnrichmentCatalog();
    const apify = cat.providers.find((p) => p.id === "apify");
    const hunter = cat.providers.find((p) => p.id === "hunter");
    const native = cat.providers.find((p) => p.id === "opsai_native");
    assert.equal(apify.implemented, true);
    assert.equal(hunter.implemented, true);
    assert.equal(
      apify.operations.find((o) => o.id === "enrich_person").supported,
      true
    );
    assert.equal(
      apify.operations.find((o) => o.id === "find_work_email").supported,
      false
    );
    assert.equal(
      hunter.operations.find((o) => o.id === "find_work_email").supported,
      true
    );
    assert.equal(
      hunter.operations.find((o) => o.id === "verify_work_email").supported,
      true
    );
    assert.equal(cat.apifyActors.profile.id, PROFILE_ACTOR.id);
    assert.equal(cat.apifyActors.profile.build, "1.0.33");
    assert.equal(cat.apifyActors.company.id, COMPANY_ACTOR.id);
    assert.equal(SHEETS_COMPAT_PATHS.length, 20);
    // Native fields must not advertise credits
    const nativeFields = cat.fieldsByProvider.opsai_native.requirement;
    assert.ok(nativeFields.every((f) => f.mayConsumeCredits === false));
    assert.ok(
      nativeFields.every((f) => /Local extraction/i.test(f.availabilityLabel || ""))
    );
    assert.ok(native.note.toLowerCase().includes("no external"));
  });

  await check("M132-2 Actor contracts + pricing", () => {
    assert.equal(PROFILE_ACTOR.id, "kTfhD8wSCMRXlhNmE");
    assert.equal(PROFILE_ACTOR.modes.profileDetail, "profile-detail");
    assert.equal(PROFILE_ACTOR.events.profileBasicUsd, 0.003);
    assert.equal(PROFILE_ACTOR.events.profileFullUsd, 0.005);
    assert.ok(estimateProfileCharge("basic", 1) < estimateProfileCharge("full", 1));
    assert.equal(COMPANY_ACTOR.implemented, true);
    assert.equal(COMPANY_ACTOR.noCookies, true);
  });

  await check("M132-3 Profile normalization + current employment", () => {
    const mapped = mapProfile(
      fixture.apifyProfile,
      "https://www.linkedin.com/in/neha-kapoor"
    );
    assert.equal(mapped.patch["author.headline"], "VP Marketing at BrightCart");
    assert.equal(mapped.patch["author.company"], "BrightCart");
    assert.equal(mapped.patch["author.location"], "Mumbai, India");
    assert.equal(
      mapped.patch["company.linkedinUrl"],
      "https://www.linkedin.com/company/brightcart"
    );
    const cur = pickCurrentCompany(fixture.apifyProfile);
    assert.equal(cur.companyName, "BrightCart");
    assert.notEqual(cur.companyName, "OldCo");
  });

  await check("M132-4 Profile identity mismatch rejected", () => {
    const mapped = mapProfile(
      fixture.apifyProfile,
      "https://www.linkedin.com/in/someone-else"
    );
    assert.equal(mapped.status, "identity_mismatch");
    assert.equal(Object.keys(mapped.patch).length, 0);
  });

  await check("M132-5 Company map — funding must not become annualTurnover", () => {
    const mapped = mapCompany(fixture.apifyCompany);
    assert.equal(mapped.patch["company.website"], "https://brightcart.example");
    assert.equal(mapped.patch["company.industry"], "Retail, E-commerce");
    assert.equal(mapped.patch["company.employeeSize"], "120");
    assert.equal(mapped.patch["company.foundedYear"], "2018");
    // Fixture only has fundingData — must not map into annualTurnover (M13.2.1).
    assert.equal(mapped.patch["company.annualTurnover"], undefined);
    const withRevenue = mapCompany({
      ...fixture.apifyCompany,
      annualRevenue: "$8M ARR",
    });
    assert.equal(withRevenue.patch["company.annualTurnover"], "$8M ARR");
  });

  await check("M132-6 Apify enrich with fixtures (offline)", async () => {
    clearCache();
    const result = await enrichItems({
      items: [{ json: fixture.leads[0] }],
      provider: "apify",
      operation: "enrich_person",
      selectedFields: [
        "author.headline",
        "author.company",
        "author.location",
      ],
      enrichMissingOnly: true,
      allowLive: false,
      fixtureProfile: fixture.apifyProfile,
      workspaceId: null,
    });
    const row = result.items[0].json;
    assert.equal(row.author.headline, "VP Marketing at BrightCart");
    assert.equal(row.author.company, "BrightCart");
    assert.equal(row.author.location, "Mumbai, India");
    assert.equal(row.content, fixture.leads[0].content);
    assert.equal(row.sourcePostUrl, fixture.leads[0].sourcePostUrl);
    assert.ok(result.report.enriched >= 1);
  });

  await check("M132-7 Apify company enrich with fixtures", async () => {
    clearCache();
    const result = await enrichItems({
      items: [{ json: fixture.leads[1] }],
      provider: "apify",
      operation: "enrich_company",
      selectedFields: [
        "company.website",
        "company.industry",
        "company.employeeSize",
        "company.description",
      ],
      enrichMissingOnly: true,
      allowLive: false,
      fixtureCompany: fixture.apifyCompany,
    });
    const row = result.items[0].json;
    assert.equal(row.company.website, "https://brightcart.example");
    assert.equal(row.company.industry, "Retail, E-commerce");
    assert.ok(row.author.company === "BrightCart");
  });

  await check("M132-8 Missing-only preserves populated fields", async () => {
    clearCache();
    const lead = {
      ...fixture.leads[0],
      author: {
        ...fixture.leads[0].author,
        headline: "Keep Me",
        company: null,
      },
    };
    const result = await enrichItems({
      items: [{ json: lead }],
      provider: "apify",
      operation: "enrich_person",
      selectedFields: ["author.headline", "author.company"],
      enrichMissingOnly: true,
      allowLive: false,
      fixtureProfile: fixture.apifyProfile,
    });
    assert.equal(result.items[0].json.author.headline, "Keep Me");
    assert.equal(result.items[0].json.author.company, "BrightCart");
  });

  await check("M132-9 Hunter finder + verification status", async () => {
    clearCache();
    const mapped = mapFinderResult(fixture.hunterFinder);
    assert.equal(mapped.patch["contact.workEmail"], "neha@brightcart.example");
    assert.equal(mapped.verificationStatus, "valid");
    assert.equal(
      mapped.fieldMeta["contact.workEmail"].valueKind,
      "confirmed"
    );

    const result = await enrichItems({
      items: [
        {
          json: {
            ...fixture.leads[0],
            author: { ...fixture.leads[0].author, company: "BrightCart" },
            company: { website: "https://brightcart.example" },
          },
        },
      ],
      provider: "hunter",
      operation: "find_work_email",
      enrichMissingOnly: true,
      allowLive: false,
      fixtureFinder: fixture.hunterFinder,
    });
    assert.equal(
      result.items[0].json.contact.workEmail,
      "neha@brightcart.example"
    );
  });

  await check("M132-10 Hunter verify-only", async () => {
    clearCache();
    const result = await enrichItems({
      items: [
        {
          json: {
            author: { name: "Neha Kapoor" },
            contact: { workEmail: "neha@brightcart.example" },
          },
        },
      ],
      provider: "hunter",
      operation: "verify_work_email",
      allowLive: false,
      fixtureVerifier: fixture.hunterVerifier,
    });
    const meta =
      result.items[0].json._enrichment ||
      result.items[0].json.enrichmentDetail;
    assert.ok(result.items[0].json.contact.workEmail);
    assert.ok(meta || result.report.processed === 1);
  });

  await check("M132-11 Field capability matrix", () => {
    assert.equal(fieldCapability("opsai_native", "author.headline").mayConsumeCredits, false);
    // M13.2.12: explicit designation / contact / website extractable from post content.
    assert.equal(fieldCapability("opsai_native", "author.headline").supported, true);
    assert.equal(fieldCapability("opsai_native", "contact.workEmail").supported, true);
    assert.equal(fieldCapability("opsai_native", "company.website").supported, true);
    assert.equal(fieldCapability("opsai_native", "requirement.budget").label, "Local extraction");
    assert.equal(fieldCapability("apify", "contact.workEmail").supported, false);
    assert.equal(fieldCapability("hunter", "contact.workEmail").supported, true);
    assert.equal(fieldCapability("hunter", "company.industry").supported, false);
    assert.ok(providerSupportsOperation("apify", "enrich_lead").supported);
    assert.ok(!providerSupportsOperation("hunter", "enrich_company").supported);
  });

  await check("M132-12 Sanitize billing + profileDepth", () => {
    const dirty = sanitizeDataEnrichmentNodeData({
      dataProvider: "apify",
      apifyBillingMode: "PAID",
      profileDepth: "FULL",
      apiToken: "secret-should-strip",
      maxLeads: 999,
    });
    assert.equal(dirty.apifyBillingMode, "paid");
    assert.equal(dirty.profileDepth, "full");
    assert.equal(dirty.maxLeads, 100);
    assert.equal(dirty.apiToken, undefined);
  });

  await check("M132-13 executeDataEnrichmentNode Apify fixture path", async () => {
    clearCache();
    const out = await executeDataEnrichmentNode(
      {
        data: {
          dataProvider: "apify",
          operation: "enrich_person",
          selectedFields: ["author.headline", "author.company"],
          enrichMissingOnly: true,
          profileDepth: "basic",
          apifyBillingMode: "free",
        },
      },
      {
        items: [{ json: fixture.leads[0] }],
        allowLive: false,
        fixtureProfile: fixture.apifyProfile,
      }
    );
    assert.equal(out.items[0].json.author.company, "BrightCart");
    assert.equal(out.meta.dataProvider, "apify");
  });

  await check("M132-14 UI + routes registration", () => {
    const ui = fs.readFileSync(
      path.join(
        __dirname,
        "../../frontend/src/components/workflows/params/DataEnrichmentFields.tsx"
      ),
      "utf8"
    );
    assert.doesNotMatch(ui, /Apify \(gated\)/);
    assert.doesNotMatch(ui, /Hunter\.io \(gated\)/);
    assert.match(ui, /Billing mode/);
    assert.match(ui, /Profile depth/);
    assert.match(ui, /Refresh usage/);
    assert.match(ui, /availabilityLabel/);
    assert.doesNotMatch(ui, /may use credits/);
    const routes = fs.readFileSync(
      path.join(__dirname, "../modules/workflows/workflows.routes.js"),
      "utf8"
    );
    assert.match(routes, /data-enrichment\/test-hunter/);
    const mig = fs.readFileSync(
      path.join(__dirname, "../migrations/039_workflow_enrichment_cache.sql"),
      "utf8"
    );
    assert.match(mig, /workflow_enrichment_cache/);
  });

  console.log(`\nM13.2 offline: ${passed} checks passed`);
  if (process.exitCode) {
    console.error("M13.2 FAIL");
  } else {
    console.log("M13.2 PASS");
  }
})();
