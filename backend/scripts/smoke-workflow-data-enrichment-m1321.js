/**
 * M13.2.1 — Provider retention, turnover fix, live-readiness structure (offline).
 * No live billable enrichment.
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

(async () => {
  console.log("\nM13.2.1 Data Enrichment — retention & readiness");

  const {
    getDataEnrichmentCatalog,
  } = require("../services/workflowDataEnrichment.service");
  const { mapCompany } = require("../services/dataEnrichment/providers/apify");
  const { PROVIDER_ORDER, PROVIDERS } = require("../services/dataEnrichment/constants");

  await check("M1321-1 All four providers retained in priority order", () => {
    const cat = getDataEnrichmentCatalog();
    assert.deepEqual(
      cat.providers.map((p) => p.id),
      ["opsai_native", "apify", "apollo", "hunter"]
    );
    assert.deepEqual(PROVIDER_ORDER, [
      "opsai_native",
      "apify",
      "apollo",
      "hunter",
    ]);
    assert.equal(cat.providerPriority.default, "opsai_native");
    assert.equal(cat.providerPriority.primaryExternal, "apify");
    assert.equal(cat.providerPriority.autoSwitch, false);
    assert.ok(cat.providers.every((p) => p.implemented === true));
    assert.equal(PROVIDERS.opsai_native.role, "default_free");
    assert.equal(PROVIDERS.apify.role, "primary_external");
    assert.equal(PROVIDERS.apollo.role, "optional_premium");
    assert.equal(PROVIDERS.hunter.role, "optional_email");
  });

  await check("M1321-2 Funding never maps to annualTurnover", () => {
    const mapped = mapCompany({
      name: "Acme",
      website: "https://acme.example",
      fundingData: { totalRaisedPrinted: "$50M", lastRoundAmount: "$10M" },
      funding: { totalRaisedPrinted: "$50M" },
    });
    assert.equal(mapped.patch["company.annualTurnover"], undefined);
    const genuine = mapCompany({
      name: "Acme",
      annualTurnover: "£12M",
    });
    assert.equal(genuine.patch["company.annualTurnover"], "£12M");
  });

  await check("M1321-3 Catalog notes forbid unverified cheapness claims", () => {
    const cat = getDataEnrichmentCatalog();
    assert.ok(
      cat.notes.some((n) => /cheaper without verified/i.test(n))
    );
    assert.ok(
      cat.notes.some((n) => /never from funding/i.test(n))
    );
  });

  await check("M1321-4 UI retains four providers with priority labels", () => {
    const ui = fs.readFileSync(
      path.join(
        __dirname,
        "../../frontend/src/components/workflows/params/DataEnrichmentFields.tsx"
      ),
      "utf8"
    );
    assert.match(ui, /OpsAi Native — default/);
    assert.match(ui, /Apify — primary external/);
    assert.match(ui, /Apollo\.ai — optional premium/);
    assert.match(ui, /Hunter\.io — optional email/);
    assert.match(ui, /never switched automatically/i);
    assert.doesNotMatch(ui, /Apify \(gated\)/);
  });

  await check("M1321-5 Canvas defaults Native + basic + free", () => {
    const canvas = fs.readFileSync(
      path.join(
        __dirname,
        "../../frontend/src/components/workflows/WorkflowCanvas.tsx"
      ),
      "utf8"
    );
    assert.match(
      canvas,
      /case "dataEnrichment":[\s\S]*?dataProvider: "opsai_native"/
    );
    assert.match(canvas, /profileDepth: "basic"/);
    assert.match(canvas, /apifyBillingMode: "free"/);
  });

  await check("M1321-6 Live diagnose script requires approval gate", () => {
    const script = fs.readFileSync(
      path.join(__dirname, "diagnose-data-enrichment-m1321-live.js"),
      "utf8"
    );
    assert.match(script, /ENRICHMENT_LIVE_APPROVED/);
    assert.match(script, /connectivity-only/);
    assert.match(script, /--enrich=apify-profile/);
    assert.match(script, /--enrich=hunter-find/);
    assert.match(script, /maxLeads: 1/);
    assert.match(script, /\[redacted\]/);
  });

  await check("M1321-7 Sheets 20 paths unchanged", () => {
    const { SHEETS_COMPAT_PATHS } = require("../services/dataEnrichment/outputContract");
    assert.equal(SHEETS_COMPAT_PATHS.length, 20);
  });

  console.log(`\nM13.2.1 offline: ${passed} checks passed`);
  if (!process.exitCode) console.log("M13.2.1 PASS");
  else console.error("M13.2.1 FAIL");
})();
