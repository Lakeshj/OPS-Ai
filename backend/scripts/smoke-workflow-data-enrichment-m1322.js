/**
 * M13.2.2 — Zero-output fix, item preservation, inheritance, identity auto-map (offline).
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
  console.log("\nM13.2.2 Data Enrichment — zero-output & config simplify");

  const {
    executeDataEnrichmentNode,
    sanitizeDataEnrichmentNodeData,
    resolveIncomingItems,
    resolveApifyConnection,
    autoDetectInputMap,
  } = require("../services/workflowDataEnrichment.service");
  const { enrichItems } = require("../services/dataEnrichment/execute");
  const fixture = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "fixtures/data-enrichment-m132.json"),
      "utf8"
    )
  );

  await check("M1322-1 Root cause: inputItems vs items map", async () => {
    // Engine-shaped context: items is a map, inputItems holds leads.
    const fakeMap = { upstream: [{ json: fixture.leads[0] }] };
    assert.equal(Array.isArray(fakeMap), false);
    const fromEngine = resolveIncomingItems({
      inputItems: [{ json: fixture.leads[0] }, { json: fixture.leads[1] }],
      items: fakeMap,
    });
    assert.equal(fromEngine.length, 2);

    // Bug reproduction: old code used context.items only → 0.
    const buggy = Array.isArray(fakeMap) ? fakeMap : [];
    assert.equal(buggy.length, 0);

    const out = await executeDataEnrichmentNode(
      {
        id: "enrich1",
        data: {
          dataProvider: "opsai_native",
          operation: "enrich_lead",
          selectedFields: ["requirement.budget", "matchedCategories"],
        },
      },
      {
        inputItems: [{ json: fixture.leads[0] }],
        items: fakeMap,
        allowLive: false,
        runId: "run-test",
      }
    );
    assert.equal(out.items.length, 1);
    assert.equal(out.resolved.itemsIn, 1);
    assert.equal(out.resolved.itemsOut, 1);
    assert.ok(out.items[0].json.requirement?.budget);
  });

  await check("M1322-2 Empty input returns No Input Data, not fabricated rows", async () => {
    const out = await executeDataEnrichmentNode(
      { id: "enrich-empty", data: { dataProvider: "opsai_native" } },
      { inputItems: [], items: {}, allowLive: false }
    );
    assert.equal(out.items.length, 0);
    assert.equal(out.resolved.noInput, true);
    assert.match(out.meta.message, /No Input Data/i);
  });

  await check("M1322-3 One-in one-out; multi-in preserved including beyond maxLeads", async () => {
    const leads = [
      { json: fixture.leads[0] },
      { json: fixture.leads[1] },
      { json: { ...fixture.leads[0], sourcePostId: "extra-3" } },
    ];
    const result = await enrichItems({
      items: leads,
      provider: "opsai_native",
      operation: "enrich_lead",
      selectedFields: ["requirement.budget"],
      maxLeads: 2,
      allowLive: false,
    });
    assert.equal(result.items.length, 3);
    assert.equal(result.report.notProcessed, 1);
    assert.equal(result.items[2].json.enrichmentStatus, "not_processed");
    assert.equal(result.items[2].json.sourcePostId, "extra-3");
  });

  await check("M1322-4 Provider failure preserves original record", async () => {
    const result = await enrichItems({
      items: [{ json: { author: { name: "X", profileUrl: "https://www.linkedin.com/in/x" } } }],
      provider: "apify",
      operation: "enrich_person",
      selectedFields: ["author.headline"],
      allowLive: false,
    });
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].json.author.name, "X");
    assert.ok(
      ["skipped", "unmatched", "enriched"].includes(
        result.items[0].json.enrichmentStatus
      )
    );
  });

  await check("M1322-5 Apify inheritance from unambiguous upstream", () => {
    const graph = {
      nodes: [
        {
          id: "li1",
          type: "linkedinLeadDiscovery",
          data: {
            label: "LI Discovery",
            dataProvider: "apify",
            apifyCredentialId: "cred-apify-1",
            apifyBillingMode: "free",
          },
        },
        { id: "en1", type: "dataEnrichment", data: { dataProvider: "apify" } },
      ],
      edges: [{ source: "li1", target: "en1" }],
    };
    const resolved = resolveApifyConnection({
      data: { apifyConnectionMode: "inherit" },
      graph,
      nodeId: "en1",
    });
    assert.equal(resolved.mode, "inherit");
    assert.equal(resolved.apifyCredentialId, "cred-apify-1");
    assert.equal(resolved.apifyBillingMode, "free");
    assert.equal(resolved.inheritFromNodeId, "li1");
  });

  await check("M1322-6 Independent mode uses node credential", () => {
    const resolved = resolveApifyConnection({
      data: {
        apifyConnectionMode: "independent",
        apifyCredentialId: "cred-local",
        apifyBillingMode: "paid",
      },
      graph: { nodes: [], edges: [] },
      nodeId: "en1",
    });
    assert.equal(resolved.mode, "independent");
    assert.equal(resolved.apifyCredentialId, "cred-local");
    assert.equal(resolved.apifyBillingMode, "paid");
  });

  await check("M1322-7 Sheets flat header auto-map", () => {
    const sample = {
      "Lead Name": "Neha",
      "LinkedIn Profile URL": "https://www.linkedin.com/in/neha-kapoor",
      "Company Name": "BrightCart",
      Content: "Need SEO",
    };
    const map = autoDetectInputMap(sample, {});
    assert.equal(map.fullName, "Lead Name");
    assert.equal(map.linkedinProfileUrl, "LinkedIn Profile URL");
    assert.equal(map.companyName, "Company Name");
    assert.equal(map.requirementContent, "Content");
  });

  await check("M1322-8 LinkedIn nested auto-map + preserve saved", () => {
    const map = autoDetectInputMap(fixture.leads[0], {
      fullName: "author.name",
      linkedinProfileUrl: "custom.profile",
    });
    assert.equal(map.fullName, "author.name");
    // custom path preserved even if it does not resolve
    assert.equal(map.linkedinProfileUrl, "custom.profile");
  });

  await check("M1322-9 Missing-only / refresh mutually exclusive", () => {
    const a = sanitizeDataEnrichmentNodeData({
      refreshExisting: true,
      enrichMissingOnly: true,
    });
    assert.equal(a.refreshExisting, true);
    assert.equal(a.enrichMissingOnly, false);
    const b = sanitizeDataEnrichmentNodeData({
      enrichMissingOnly: true,
      refreshExisting: false,
    });
    assert.equal(b.enrichMissingOnly, true);
    assert.equal(b.refreshExisting, false);
  });

  await check("M1322-10 UI advanced + inheritance labels present", () => {
    const ui = fs.readFileSync(
      path.join(
        __dirname,
        "../../frontend/src/components/workflows/params/DataEnrichmentFields.tsx"
      ),
      "utf8"
    );
    assert.match(ui, /Inherit from connected discovery node/);
    assert.match(ui, /Configure independently/);
    assert.match(ui, /Advanced settings/);
    assert.match(ui, /Enrich missing fields only \(default\)/);
    assert.match(ui, /No Input Data/);
    const service = fs.readFileSync(
      path.join(__dirname, "../services/workflowDataEnrichment.service.js"),
      "utf8"
    );
    assert.match(service, /resolveIncomingItems/);
    assert.match(service, /context\.inputItems/);
    assert.match(service, /allowLive !== false/);
    assert.match(service, /enrichment_started|logEnrichment\("started"/);
  });

  await check("M1322-11 Output counts in meta for editor", async () => {
    const out = await executeDataEnrichmentNode(
      {
        data: {
          dataProvider: "opsai_native",
          selectedFields: ["requirement.budget"],
        },
      },
      {
        inputItems: [{ json: fixture.leads[0] }, { json: fixture.leads[1] }],
        allowLive: false,
      }
    );
    assert.match(out.meta.message, /in=2/);
    assert.match(out.meta.message, /out=2/);
    assert.equal(out.output.counts.input, 2);
    assert.equal(out.output.counts.output, 2);
  });

  console.log(`\nM13.2.2 offline: ${passed} checks passed`);
  if (!process.exitCode) console.log("M13.2.2 PASS");
  else console.error("M13.2.2 FAIL");
})();
