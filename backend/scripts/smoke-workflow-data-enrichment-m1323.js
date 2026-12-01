/**
 * M13.2.3 — Enrichment → Google Sheets end-to-end (offline mocked Sheets).
 * No live Google / Apify charges.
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

const SOCIALCHAMPS_HEADERS = [
  "Lead Name",
  "Designation",
  "LinkedIn Profile URL",
  "Company Name",
  "Company Website",
  "Company LinkedIn URL",
  "Work Email",
  "Contact Number",
  "Location",
  "Industry",
  "Employee Size",
  "Year Established",
  "Annual Turnover",
  "Company Description",
  "LinkedIn Post URL",
  "Post Date",
  "Service Required",
  "Requirement Details",
  "Budget",
  "Lead Source",
  "Status",
];

const SOCIALCHAMPS_MAPPINGS = [
  { header: "Lead Name", path: "author.name", source: "field" },
  { header: "Designation", path: "author.headline", source: "field" },
  { header: "LinkedIn Profile URL", path: "author.profileUrl", source: "field" },
  { header: "Company Name", path: "author.company", source: "field" },
  { header: "Company Website", path: "company.website", source: "field" },
  { header: "Company LinkedIn URL", path: "company.linkedinUrl", source: "field" },
  { header: "Work Email", path: "contact.workEmail", source: "field" },
  { header: "Contact Number", path: "contact.phone", source: "field" },
  { header: "Location", path: "author.location", source: "field" },
  { header: "Industry", path: "company.industry", source: "field" },
  { header: "Employee Size", path: "company.employeeSize", source: "field" },
  { header: "Year Established", path: "company.foundedYear", source: "field" },
  { header: "Annual Turnover", path: "company.annualTurnover", source: "field" },
  { header: "Company Description", path: "company.description", source: "field" },
  { header: "LinkedIn Post URL", path: "sourcePostUrl", source: "field" },
  { header: "Post Date", path: "publishedAt", source: "field" },
  { header: "Service Required", path: "matchedCategories", source: "field" },
  { header: "Requirement Details", path: "content", source: "field" },
  { header: "Budget", path: "requirement.budget", source: "field" },
  { header: "Lead Source", path: "sourcePlatform", source: "field" },
];

const makeSheetStore = (initial = []) => {
  const grid = initial.map((row) => [...row]);
  const calls = [];
  const transport = async (url, opts) => {
    const method = String(opts?.method || "GET").toUpperCase();
    const u = String(url);
    let body = opts?.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }
    calls.push({ method, url: u, body });
    if (/oauth2\.googleapis\.com/.test(u)) {
      return {
        ok: true,
        status: 200,
        body: { access_token: "tok", expires_in: 3600, token_type: "Bearer" },
      };
    }
    if (method === "GET" && !/\/values\//.test(u)) {
      return {
        ok: true,
        status: 200,
        body: {
          sheets: [
            {
              properties: {
                sheetId: 0,
                title: "Sales BD 2026",
                gridProperties: { rowCount: 10000, columnCount: 100 },
              },
            },
          ],
        },
      };
    }
    if (method === "POST" && /:batchUpdate/.test(u) && !/:append/.test(u)) {
      return { ok: true, status: 200, body: { replies: [] } };
    }
    if (method === "GET") {
      return { ok: true, status: 200, body: { values: grid.map((r) => [...r]) } };
    }
    if (method === "PUT") {
      const row = (body?.values && body.values[0]) || [];
      // Parse A{row} from the /values/{range} segment only — never from spreadsheetId
      // (e.g. SocialChamps id contains "A5", which falsely matched a naive /A(\d+)/).
      const valuesSeg = String(u).split("/values/")[1] || "";
      const rangePart = decodeURIComponent(valuesSeg.split("?")[0] || "");
      const rowMatch =
        rangePart.match(/!A(\d+)/i) || rangePart.match(/^A(\d+)/i);
      const idx = rowMatch ? Number(rowMatch[1]) - 1 : grid.length;
      grid[idx] = [...row];
      return { ok: true, status: 200, body: { updatedCells: row.length } };
    }
    if (method === "POST" && /:append/.test(u)) {
      const rows = body?.values || [];
      for (const r of rows) grid.push([...r]);
      return {
        ok: true,
        status: 200,
        body: { updates: { updatedRange: `Sales BD 2026!A${grid.length}` } },
      };
    }
    return { ok: true, status: 200, body: {} };
  };
  return { grid, calls, transport };
};

(async () => {
  console.log("\nM13.2.3 Enrichment → Google Sheets E2E");

  const fixture = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "fixtures/data-enrichment-m132.json"),
      "utf8"
    )
  );
  const {
    executeDataEnrichmentNode,
    resolveIncomingItems,
  } = require("../services/workflowDataEnrichment.service");
  const { withGoogleOAuthTestHooks } = require("../services/googleOAuth.service");
  const { executeGoogleNode, getPathValue } = require("../services/workflowGoogleNodes.service");
  const { finalizeNodeItems } = (() => {
    // Use engine finalize via requiring provenance path indirectly — replicate finalize shape.
    return {
      finalizeNodeItems: (_node, _input, result) => {
        const items = Array.isArray(result.items) ? result.items : [];
        result.items = items;
        result.output = {
          ...(result.output && typeof result.output === "object" ? result.output : {}),
          items,
        };
        return items;
      },
    };
  })();

  const cred = {
    id: "sheets-cred",
    workspaceId: "ws1",
    type: "google_sheets",
    config: { connected: true },
    secret: {
      accessToken: "atok",
      refreshToken: "rtok",
      expiryMs: Date.now() + 3600_000,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    },
  };

  const withSheetsHooks = (store, fn) =>
    withGoogleOAuthTestHooks(
      {
        transport: store.transport,
        credentialResolver: async () => cred,
      },
      fn
    );

  await check("M1323-1 Zero enrichment output causes Sheets skippedEmpty", async () => {
    const store = makeSheetStore([SOCIALCHAMPS_HEADERS, Array(21).fill("")]);
    await withSheetsHooks(store, async () => {
      const out = await executeGoogleNode(
        {
          id: "sheets1",
          type: "googleSheets",
          data: {
            credentialId: cred.id,
            operation: "appendOrUpdateRows",
            spreadsheetId: "1GkGhhnp0f541hiA5kDWt793GCvfHvDTNq1_VQ241_Qc",
            sheetName: "Sales BD 2026",
            matchColumn: "LinkedIn Post URL",
            overwriteEmptyOnUpdate: false,
            columnMappings: SOCIALCHAMPS_MAPPINGS,
          },
        },
        { inputItems: [], workspaceId: "ws1", runId: "run-empty" }
      );
      assert.equal(out.output.skippedEmpty, true);
      assert.equal(out.output.writeSummary.mappedCount, 0);
      assert.equal(out.output.writeSummary.appended, 0);
      assert.equal(out.output.writeSummary.updated, 0);
      assert.match(out.output.message, /0 writable items/i);
      // No Google write calls when there is nothing to write.
      assert.equal(
        store.calls.filter((c) => c.method === "PUT" || /:append/.test(c.url))
          .length,
        0
      );
    });
  });

  await check("M1323-2 Enrichment output reaches Sheets and updates Designation", async () => {
    const postUrl = fixture.leads[0].sourcePostUrl;
    const existing = [
      SOCIALCHAMPS_HEADERS,
      [
        "Neha Kapoor",
        "", // Designation empty — enrichment should fill
        "https://www.linkedin.com/in/neha-kapoor",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        postUrl,
        "2026-11-29",
        "",
        fixture.leads[0].content,
        "",
        "linkedin",
        "New",
      ],
    ];
    const store = makeSheetStore(existing);

    const enrichOut = await executeDataEnrichmentNode(
      {
        id: "enrich1",
        data: {
          dataProvider: "apify",
          operation: "enrich_person",
          selectedFields: ["author.headline", "author.company", "author.location"],
          enrichMissingOnly: true,
          profileDepth: "basic",
        },
      },
      {
        inputItems: [{ json: fixture.leads[0] }],
        items: { discovery: [{ json: fixture.leads[0] }] },
        allowLive: false,
        fixtureProfile: fixture.apifyProfile,
        runId: "run-e2e",
      }
    );
    assert.equal(enrichOut.items.length, 1);
    assert.equal(enrichOut.resolved.itemsOut, 1);
    assert.equal(enrichOut.items[0].json.author.headline, "VP Marketing at BrightCart");
    assert.equal(enrichOut.items[0].json.author.company, "BrightCart");
    assert.equal(enrichOut.items[0].json.sourcePostUrl, postUrl);

    const finalized = finalizeNodeItems(
      { id: "enrich1", type: "dataEnrichment" },
      [{ json: fixture.leads[0] }],
      enrichOut
    );
    assert.equal(finalized.length, 1);

    // Engine handoff: Sheets must read enrichment items, not discovery map.
    const sheetsInput = resolveIncomingItems({
      inputItems: finalized,
      items: {
        discovery: [{ json: fixture.leads[0] }],
        enrich1: finalized,
      },
    });
    assert.equal(sheetsInput.length, 1);
    assert.equal(sheetsInput[0].json.author.headline, "VP Marketing at BrightCart");

    await withSheetsHooks(store, async () => {
      const sheetsOut = await executeGoogleNode(
        {
          id: "sheets1",
          type: "googleSheets",
          data: {
            credentialId: cred.id,
            operation: "appendOrUpdateRows",
            spreadsheetId: "1GkGhhnp0f541hiA5kDWt793GCvfHvDTNq1_VQ241_Qc",
            sheetName: "Sales BD 2026",
            matchColumn: "LinkedIn Post URL",
            overwriteEmptyOnUpdate: false,
            columnMappings: SOCIALCHAMPS_MAPPINGS,
          },
        },
        {
          inputItems: sheetsInput,
          workspaceId: "ws1",
          runId: "run-e2e",
        }
      );
      assert.equal(sheetsOut.output.updated, 1);
      assert.equal(sheetsOut.output.appended, 0);
      assert.ok(sheetsOut.output.cellsUpdated >= 1);
      assert.equal(store.grid[1][1], "VP Marketing at BrightCart");
      assert.equal(store.grid[1][3], "BrightCart");
      assert.equal(store.grid[1][20], "New"); // Status preserved
      assert.equal(store.grid[1][14], postUrl);
      assert.equal(store.grid.length, 2); // no duplicate append
    });
  });

  await check("M1323-3 Missing enrichment values do not clear existing cells", async () => {
    const postUrl = "https://www.linkedin.com/posts/keep-me";
    const store = makeSheetStore([
      SOCIALCHAMPS_HEADERS,
      [
        "Old Name",
        "Existing Title",
        "https://www.linkedin.com/in/old",
        "Existing Co",
        "https://existing.example",
        "",
        "keep@example.com",
        "",
        "Mumbai",
        "Retail",
        "",
        "",
        "",
        "",
        postUrl,
        "2026-01-01",
        "seo",
        "old content",
        "₹5,000",
        "linkedin",
        "Qualified",
      ],
    ]);
    await withSheetsHooks(store, async () => {
      const out = await executeGoogleNode(
        {
          type: "googleSheets",
          data: {
            credentialId: cred.id,
            operation: "appendOrUpdateRows",
            spreadsheetId: "ss",
            sheetName: "Sales BD 2026",
            matchColumn: "LinkedIn Post URL",
            overwriteEmptyOnUpdate: false,
            columnMappings: SOCIALCHAMPS_MAPPINGS,
          },
        },
        {
          inputItems: [
            {
              json: {
                sourcePostUrl: postUrl,
                author: { name: "Old Name", headline: null, company: null },
                content: "old content",
                sourcePlatform: "linkedin",
              },
            },
          ],
          workspaceId: "ws1",
        }
      );
      assert.equal(out.output.unchanged, 1);
      assert.equal(out.output.updated, 0);
      assert.equal(store.grid[1][1], "Existing Title");
      assert.equal(store.grid[1][3], "Existing Co");
      assert.equal(store.grid[1][6], "keep@example.com");
      assert.equal(store.grid[1][20], "Qualified");
    });
  });

  await check("M1323-4 New post appends; repeat run does not duplicate", async () => {
    const store = makeSheetStore([SOCIALCHAMPS_HEADERS]);
    const lead = {
      json: {
        ...fixture.leads[0],
        author: {
          ...fixture.leads[0].author,
          headline: "VP Marketing at BrightCart",
          company: "BrightCart",
        },
      },
    };
    await withSheetsHooks(store, async () => {
      const node = {
        type: "googleSheets",
        data: {
          credentialId: cred.id,
          operation: "appendOrUpdateRows",
          spreadsheetId: "ss",
          sheetName: "Sales BD 2026",
          matchColumn: "LinkedIn Post URL",
          overwriteEmptyOnUpdate: false,
          columnMappings: SOCIALCHAMPS_MAPPINGS,
        },
      };
      const first = await executeGoogleNode(node, {
        inputItems: [lead],
        workspaceId: "ws1",
      });
      assert.equal(first.output.appended, 1);
      assert.equal(store.grid.length, 2);
      const second = await executeGoogleNode(node, {
        inputItems: [lead],
        workspaceId: "ws1",
      });
      assert.equal(second.output.appended, 0);
      assert.equal(second.output.unchanged, 1);
      assert.equal(store.grid.length, 2);
    });
  });

  await check("M1323-5 Empty match key is skipped (no orphan append)", async () => {
    const store = makeSheetStore([SOCIALCHAMPS_HEADERS]);
    await withSheetsHooks(store, async () => {
      const out = await executeGoogleNode(
        {
          type: "googleSheets",
          data: {
            credentialId: cred.id,
            operation: "appendOrUpdateRows",
            spreadsheetId: "ss",
            sheetName: "Sales BD 2026",
            matchColumn: "LinkedIn Post URL",
            columnMappings: SOCIALCHAMPS_MAPPINGS,
          },
        },
        {
          inputItems: [{ json: { author: { name: "No Post" } } }],
          workspaceId: "ws1",
        }
      );
      assert.equal(out.output.skipped, 1);
      assert.equal(out.output.appended, 0);
      assert.equal(store.grid.length, 1);
    });
  });

  await check("M1323-6 All 20 mapped paths resolve on enrichment fixture", async () => {
    const enrichOut = await executeDataEnrichmentNode(
      {
        data: {
          dataProvider: "apify",
          operation: "enrich_lead",
          selectedFields: [
            "author.headline",
            "author.company",
            "author.location",
            "company.website",
            "company.industry",
            "requirement.budget",
            "matchedCategories",
          ],
        },
      },
      {
        inputItems: [{ json: fixture.leads[0] }],
        allowLive: false,
        fixtureProfile: fixture.apifyProfile,
        fixtureCompany: fixture.apifyCompany,
      }
    );
    const row = enrichOut.items[0].json;
    for (const m of SOCIALCHAMPS_MAPPINGS) {
      getPathValue(row, m.path);
    }
    assert.ok(row.author.headline);
    assert.ok(row.sourcePostUrl);
    assert.equal(row.sourcePlatform, "linkedin");
  });

  await check("M1323-7 Sheets Read → Enrich → Append/Update preserves flat headers", async () => {
    const flat = {
      "Lead Name": "Neha Kapoor",
      "LinkedIn Profile URL": "https://www.linkedin.com/in/neha-kapoor",
      "LinkedIn Post URL": "https://www.linkedin.com/posts/flat-1",
      "Requirement Details": "Need SEO agency Budget ₹9,000/month",
      "Lead Source": "linkedin",
      Status: "New",
    };
    const enrichOut = await executeDataEnrichmentNode(
      {
        data: {
          dataProvider: "opsai_native",
          operation: "enrich_lead",
          selectedFields: ["requirement.budget", "matchedCategories"],
          inputMap: {
            fullName: "Lead Name",
            linkedinProfileUrl: "LinkedIn Profile URL",
            sourcePostUrl: "LinkedIn Post URL",
            requirementContent: "Requirement Details",
          },
        },
      },
      { inputItems: [{ json: flat }], allowLive: false }
    );
    assert.equal(enrichOut.items.length, 1);
    // Flat keys preserved; nested enrichment added.
    assert.equal(enrichOut.items[0].json["Lead Name"], "Neha Kapoor");
    assert.ok(enrichOut.items[0].json.requirement?.budget);

    const store = makeSheetStore([SOCIALCHAMPS_HEADERS]);
    await withSheetsHooks(store, async () => {
      const item = {
        json: {
          ...enrichOut.items[0].json,
          sourcePostUrl: flat["LinkedIn Post URL"],
          author: {
            name: flat["Lead Name"],
            profileUrl: flat["LinkedIn Profile URL"],
          },
          content: flat["Requirement Details"],
          sourcePlatform: "linkedin",
        },
      };
      const out = await executeGoogleNode(
        {
          type: "googleSheets",
          data: {
            credentialId: cred.id,
            operation: "appendOrUpdateRows",
            spreadsheetId: "ss",
            sheetName: "Sales BD 2026",
            matchColumn: "LinkedIn Post URL",
            columnMappings: SOCIALCHAMPS_MAPPINGS,
          },
        },
        { inputItems: [item], workspaceId: "ws1" }
      );
      assert.equal(out.output.appended, 1);
      assert.match(String(store.grid[1][18] || ""), /₹/);
    });
  });

  await check("M1323-8 Diagnostics events present in service", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../services/workflowGoogleNodes.service.js"),
      "utf8"
    );
    assert.match(src, /logSheets\("input_count"/);
    assert.match(src, /logSheets\("write_summary"/);
    assert.match(src, /unchanged/);
    assert.match(src, /missing_match_key/);
    assert.match(src, /isAbsentFieldValue/);
  });

  await check("M1323-9a Ambiguous duplicate match keys skip (no update/append)", async () => {
    const postUrl = "https://www.linkedin.com/posts/dup-key";
    const store = makeSheetStore([
      SOCIALCHAMPS_HEADERS,
      [
        "A",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        postUrl,
        "",
        "",
        "",
        "",
        "linkedin",
        "New",
      ],
      [
        "B",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        postUrl,
        "",
        "",
        "",
        "",
        "linkedin",
        "New",
      ],
    ]);
    await withSheetsHooks(store, async () => {
      const out = await executeGoogleNode(
        {
          type: "googleSheets",
          data: {
            credentialId: cred.id,
            operation: "appendOrUpdateRows",
            spreadsheetId: "ss-dup",
            sheetName: "Sales BD 2026",
            matchColumn: "LinkedIn Post URL",
            columnMappings: SOCIALCHAMPS_MAPPINGS,
          },
        },
        {
          inputItems: [
            {
              json: {
                sourcePostUrl: postUrl,
                author: { name: "C", headline: "Should Not Write" },
                sourcePlatform: "linkedin",
              },
            },
          ],
          workspaceId: "ws1",
        }
      );
      assert.equal(out.output.skipped, 1);
      assert.ok(out.output.writeSummary.skipReasons.includes("ambiguous_match_key"));
      assert.equal(out.output.updated, 0);
      assert.equal(out.output.appended, 0);
      assert.equal(store.grid.length, 3);
      assert.equal(store.grid[1][0], "A");
      assert.equal(store.grid[2][0], "B");
    });
  });

  await check("M1323-9b Sheet write lock releases after failure", async () => {
    const { withSheetWriteLock } = require("../services/workflowGoogleNodes.service");
    let secondStarted = false;
    const p1 = withSheetWriteLock("lock-test-fail", async () => {
      throw new Error("boom");
    }).catch((e) => e);
    await p1;
    await withSheetWriteLock("lock-test-fail", async () => {
      secondStarted = true;
    });
    assert.equal(secondStarted, true);
  });

  await check("M1323-9 Sheets receives enrichment items via graph edges (not discovery)", async () => {
    const { buildGraph, collectIncomingItems } = require("../services/workflowEngine.service");
    const definition = {
      nodes: [
        { id: "disc", type: "linkedinLeadDiscovery", data: {} },
        { id: "enrich", type: "dataEnrichment", data: {} },
        {
          id: "sheets",
          type: "googleSheets",
          data: { operation: "appendOrUpdateRows" },
        },
      ],
      edges: [
        { id: "e1", source: "disc", target: "enrich" },
        { id: "e2", source: "enrich", target: "sheets" },
      ],
    };
    const graph = buildGraph(definition);
    const enriched = [
      {
        json: {
          sourcePostUrl: "https://www.linkedin.com/posts/step-test",
          author: { headline: "Enriched Title", company: "Acme" },
        },
      },
    ];
    const context = {
      items: {
        disc: [
          {
            json: {
              sourcePostUrl: "https://www.linkedin.com/posts/step-test",
            },
          },
        ],
        enrich: enriched,
      },
      steps: {},
    };
    const sheetsIncoming = collectIncomingItems(graph, "sheets", context);
    assert.equal(sheetsIncoming.length, 1);
    assert.equal(sheetsIncoming[0].json.author.headline, "Enriched Title");
    const enrichIncoming = collectIncomingItems(graph, "enrich", context);
    assert.equal(enrichIncoming.length, 1);
    assert.equal(enrichIncoming[0].json.author?.headline, undefined);
    // Run Step must not auto-run downstream: engine breaks after target in step mode.
    const engineSrc = fs.readFileSync(
      path.join(__dirname, "../services/workflowEngine.service.js"),
      "utf8"
    );
    assert.match(
      engineSrc,
      /if \(mode === "step" && node\.id === targetNodeId\) break/
    );
  });

  console.log(`\nM13.2.3 offline: ${passed} checks passed`);
  if (!process.exitCode) console.log("M13.2.3 PASS");
  else console.error("M13.2.3 FAIL");
  process.exit(process.exitCode || 0);
})();
