/**
 * M10.3.18 — Universal Google Sheets custom headers & dynamic mapping (offline).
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
    if (method === "POST" && /\/v4\/spreadsheets$/.test(u.replace(/\?.*/, ""))) {
      return {
        ok: true,
        status: 200,
        body: { spreadsheetId: "new-ss", properties: { title: body?.properties?.title } },
      };
    }
    if (method === "POST" && /:batchUpdate/.test(u)) {
      return { ok: true, status: 200, body: { replies: [{}] } };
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
                title: "Sheet1",
                gridProperties: { rowCount: 10000, columnCount: 100 },
              },
            },
          ],
        },
      };
    }
    if (method === "GET") {
      return { ok: true, status: 200, body: { values: grid.map((r) => [...r]) } };
    }
    if (method === "PUT") {
      const row = (body?.values && body.values[0]) || [];
      const decoded = decodeURIComponent(u);
      const m = decoded.match(/!([A-Z]+)(\d+)/i);
      if (m && Number(m[2]) === 1) {
        const startCol = m[1].toUpperCase();
        const colIndex = (() => {
          let n = 0;
          for (const ch of startCol) n = n * 26 + (ch.charCodeAt(0) - 64);
          return n - 1;
        })();
        if (!grid[0]) grid[0] = [];
        for (let i = 0; i < row.length; i += 1) {
          grid[0][colIndex + i] = row[i];
        }
      } else {
        const valuesSeg = String(u).split("/values/")[1] || "";
        const rangePart = decodeURIComponent(valuesSeg.split("?")[0] || "");
        const rowMatch =
          rangePart.match(/!A(\d+)/i) || rangePart.match(/^A(\d+)/i);
        const idx = rowMatch ? Number(rowMatch[1]) - 1 : grid.length;
        grid[idx] = [...row];
      }
      return { ok: true, status: 200, body: { updatedCells: row.length } };
    }
    if (method === "POST" && /:append/.test(u)) {
      const rows = body?.values || [];
      for (const r of rows) grid.push([...r]);
      return {
        ok: true,
        status: 200,
        body: { updates: { updatedRange: `Sheet1!A${grid.length}` } },
      };
    }
    return { ok: true, status: 200, body: {} };
  };
  return { grid, calls, transport };
};

(async () => {
  console.log("\nM10.3.18 Google Sheets custom headers & mapping");

  const { withGoogleOAuthTestHooks } = require("../services/googleOAuth.service");
  const googleNodes = () => require("../services/workflowGoogleNodes.service");
  const root = path.join(__dirname, "../..");

  const cred = {
    id: "c1",
    workspaceId: "w1",
    type: "google_sheets",
    config: { connected: true },
    secret: {
      accessToken: "tok",
      refreshToken: "ref",
      expiryMs: Date.now() + 60_000,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    },
  };

  const run = (store, data, items) =>
    withGoogleOAuthTestHooks(
      {
        transport: store.transport,
        credentialResolver: async () => cred,
      },
      () =>
        googleNodes().runSheets(
          {
            data: {
              credentialId: "c1",
              spreadsheetId: "ss1",
              sheetName: "Sheet1",
              range: "A:Z",
              hasHeaderRow: true,
              ...data,
            },
          },
          { workspaceId: "w1" },
          null,
          items
        )
    );

  const sampleItems = [
    {
      json: {
        sourcePostId: "facebook:1",
        content: "Looking for an SEO agency",
        author: { name: "Buyer Co", company: "Ops" },
        engagement: { likes: 3 },
      },
    },
  ];

  await check("M10318-1 parse supports field/static/blank/expression sources", () => {
    const mapped = googleNodes().parseColumnMappings([
      { header: "Customer Name", path: "author.name" },
      { header: "Source", source: "static", staticValue: "Meta" },
      { header: "Work Email", source: "blank" },
      { header: "Note", source: "expression", expression: "hello" },
    ]);
    assert.equal(mapped.length, 4);
    assert.equal(mapped[0].source, "field");
    assert.equal(mapped[1].source, "static");
    assert.equal(mapped[2].source, "blank");
    assert.equal(mapped[3].source, "expression");
  });

  await check("M10318-2 Empty sheet seeds arbitrary user headers", async () => {
    const store = makeSheetStore([]);
    const mappings = [
      { header: "Customer Name", path: "author.name" },
      { header: "Requirement", path: "content" },
      { header: "Source", source: "static", staticValue: "LinkedIn" },
      { header: "Work Email", source: "blank" },
    ];
    const out = await run(
      store,
      { operation: "appendRows", columnMappings: mappings },
      sampleItems
    );
    assert.equal(out.output.headersWritten, true);
    assert.deepEqual(store.grid[0], [
      "Customer Name",
      "Requirement",
      "Source",
      "Work Email",
    ]);
    assert.equal(store.grid[1][0], "Buyer Co");
    assert.equal(store.grid[1][2], "LinkedIn");
    assert.equal(store.grid[1][3], "");
  });

  await check("M10318-3 Existing different column order is respected", async () => {
    const store = makeSheetStore([
      ["Source", "Customer Name", "Requirement", "Notes"],
      ["Old", "Keep Me", "Old req", "manual"],
    ]);
    const mappings = [
      { header: "Customer Name", path: "author.name" },
      { header: "Requirement", path: "content" },
      { header: "Source", source: "static", staticValue: "X" },
    ];
    const out = await run(
      store,
      { operation: "appendRows", columnMappings: mappings },
      sampleItems
    );
    assert.equal(out.output.headersWritten, false);
    assert.deepEqual(store.grid[0], [
      "Source",
      "Customer Name",
      "Requirement",
      "Notes",
    ]);
    assert.equal(store.grid[2][0], "X");
    assert.equal(store.grid[2][1], "Buyer Co");
    assert.equal(store.grid[1][3], "manual");
  });

  await check("M10318-4 Missing columns error when addMissingColumns disabled", async () => {
    const store = makeSheetStore([["Customer Name", "Requirement"]]);
    await assert.rejects(
      () =>
        run(
          store,
          {
            operation: "appendRows",
            addMissingColumns: false,
            columnMappings: [
              { header: "Customer Name", path: "author.name" },
              { header: "Source Post ID", path: "sourcePostId" },
            ],
          },
          sampleItems
        ),
      (err) =>
        err &&
        err.code === "GOOGLE_SHEETS_HEADERS" &&
        /Source Post ID/.test(err.message)
    );
    assert.equal(store.grid.length, 1);
  });

  await check("M10318-5 Add missing columns appends headers only", async () => {
    const store = makeSheetStore([
      ["Customer Name", "Requirement"],
      ["Existing", "Old"],
    ]);
    const out = await run(
      store,
      {
        operation: "appendRows",
        addMissingColumns: true,
        columnMappings: [
          { header: "Customer Name", path: "author.name" },
          { header: "Requirement", path: "content" },
          { header: "Source Post ID", path: "sourcePostId" },
        ],
      },
      sampleItems
    );
    assert.ok(out.output.columnsAdded.includes("Source Post ID"));
    assert.equal(store.grid[0][2], "Source Post ID");
    assert.equal(store.grid[1][0], "Existing");
    assert.equal(store.grid[2][2], "facebook:1");
  });

  await check("M10318-6 Update preserves empty mapped fields by default", async () => {
    const store = makeSheetStore([
      ["Customer Name", "Requirement", "Source Post ID", "Notes"],
      ["Old Name", "Keep requirement", "facebook:1", "enrich-later"],
    ]);
    const out = await run(
      store,
      {
        operation: "appendOrUpdateRows",
        matchColumn: "Source Post ID",
        overwriteEmptyOnUpdate: false,
        columnMappings: [
          { header: "Customer Name", path: "author.name" },
          { header: "Requirement", source: "blank" },
          { header: "Source Post ID", path: "sourcePostId" },
        ],
      },
      [
        {
          json: {
            sourcePostId: "facebook:1",
            author: { name: "New Name" },
          },
        },
      ]
    );
    assert.equal(out.output.updated, 1);
    assert.equal(store.grid[1][0], "New Name");
    assert.equal(store.grid[1][1], "Keep requirement");
    assert.equal(store.grid[1][3], "enrich-later");
  });

  await check("M10318-7 overwriteEmptyOnUpdate clears cells when enabled", async () => {
    const store = makeSheetStore([
      ["Customer Name", "Requirement", "Source Post ID"],
      ["Old", "Old req", "facebook:1"],
    ]);
    await run(
      store,
      {
        operation: "appendOrUpdateRows",
        matchColumn: "Source Post ID",
        overwriteEmptyOnUpdate: true,
        columnMappings: [
          { header: "Customer Name", path: "author.name" },
          { header: "Requirement", source: "blank" },
          { header: "Source Post ID", path: "sourcePostId" },
        ],
      },
      [
        {
          json: {
            sourcePostId: "facebook:1",
            author: { name: "New" },
          },
        },
      ]
    );
    assert.equal(store.grid[1][1], "");
  });

  await check("M10318-8 autoCreateHeaders false blocks empty-sheet seed", async () => {
    const store = makeSheetStore([]);
    await assert.rejects(
      () =>
        run(
          store,
          {
            operation: "appendRows",
            autoCreateHeaders: false,
            columnMappings: [{ header: "A", path: "content" }],
          },
          sampleItems
        ),
      (err) => err && err.code === "GOOGLE_SHEETS_HEADERS"
    );
    assert.equal(store.grid.length, 0);
  });

  await check("M10318-9 Create spreadsheet writes configured headers", async () => {
    const store = makeSheetStore([]);
    const out = await run(
      store,
      {
        operation: "createSpreadsheet",
        title: "Leads DB",
        sheetName: "Pipeline",
        columnMappings: [
          { header: "Customer Name", path: "author.name" },
          { header: "Requirement", path: "content" },
        ],
      },
      []
    );
    assert.equal(out.output.headersWritten, true);
    assert.equal(store.grid[0][0], "Customer Name");
    assert.equal(store.grid[0][1], "Requirement");
  });

  await check("M10318-10 Add sheet writes configured headers", async () => {
    const store = makeSheetStore([]);
    const out = await run(
      store,
      {
        operation: "addSheet",
        sheetName: "Week 12",
        columnMappings: [
          { header: "ID", path: "sourcePostId" },
          { header: "Body", path: "content" },
        ],
      },
      []
    );
    assert.equal(out.output.headersWritten, true);
    assert.deepEqual(store.grid[0], ["ID", "Body"]);
  });

  await check("M10318-11 Ambiguous duplicate sheet headers rejected", async () => {
    const store = makeSheetStore([
      ["Customer Name", "customer name", "Requirement"],
    ]);
    await assert.rejects(
      () =>
        run(
          store,
          {
            operation: "appendRows",
            columnMappings: [
              { header: "Customer Name", path: "author.name" },
              { header: "Requirement", path: "content" },
            ],
          },
          sampleItems
        ),
      (err) => err && err.code === "GOOGLE_SHEETS_HEADERS" && /Ambiguous/i.test(err.message)
    );
  });

  await check("M10318-12 Nested field + formula neutralization", () => {
    const { resolveMappedRow, toSheetCell } = googleNodes();
    const { row } = resolveMappedRow(
      { author: { name: "=1+1" }, tags: ["a", "b"] },
      [
        { header: "Name", path: "author.name", source: "field" },
        { header: "Tags", path: "tags", source: "field" },
      ],
      "USER_ENTERED"
    );
    assert.equal(row.Name, "'=1+1");
    assert.equal(row.Tags, "a, b");
    assert.equal(toSheetCell(true), true);
    assert.equal(toSheetCell(42), 42);
  });

  await check("M10318-13 No social-platform business headers hardcoded", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../services/workflowGoogleNodes.service.js"),
      "utf8"
    );
    assert.doesNotMatch(src, /linkedin_lead_discovery/);
    assert.doesNotMatch(src, /meta_lead_discovery/);
    assert.doesNotMatch(src, /x_lead_discovery/);
    assert.doesNotMatch(src, /SocialChamps/);
    assert.match(src, /addMissingColumns/);
    assert.match(src, /overwriteEmptyOnUpdate/);
    assert.match(src, /autoCreateHeaders/);
  });

  await check("M10318-14 FE custom renderer + helpers present", () => {
    const field = fs.readFileSync(
      path.join(
        root,
        "frontend/src/components/workflows/params/GoogleSheetsColumnMappingField.tsx"
      ),
      "utf8"
    );
    assert.match(field, /Bulk paste headers/);
    assert.match(field, /Suggest fields/);
    assert.match(field, /Add missing columns automatically/);
    assert.match(field, /Leave blank/);
    const helpers = fs.readFileSync(
      path.join(
        root,
        "frontend/src/modules/workflows/googleSheetsColumnMapping.ts"
      ),
      "utf8"
    );
    assert.match(helpers, /parseBulkHeaders/);
    assert.match(helpers, /suggestFieldForHeader/);
    const schema = fs.readFileSync(
      path.join(
        root,
        "frontend/src/modules/workflows/nodeParameterSchemas.ts"
      ),
      "utf8"
    );
    assert.match(schema, /googleSheetsColumnMapping/);
  });

  await check("M10318-15 sanitize persists mapping sources", () => {
    const out = googleNodes().sanitizeGoogleSheetsNodeData({
      columnMappings: [
        { header: " A ", path: " content " },
        { header: "B", source: "blank" },
      ],
      mappingMode: "AUTOMATIC",
      addMissingColumns: "yes",
      autoCreateHeaders: 0,
    });
    assert.equal(out.columnMappings[0].header, "A");
    assert.equal(out.columnMappings[0].source, "field");
    assert.equal(out.columnMappings[1].source, "blank");
    assert.equal(out.mappingMode, "automatic");
    assert.equal(out.addMissingColumns, false);
    assert.equal(out.autoCreateHeaders, true);
  });

  await check("M10318-16 M10.3.16 regression: empty seed still works", async () => {
    const store = makeSheetStore([]);
    const out = await run(
      store,
      {
        operation: "appendRows",
        columnMappings: [
          { header: "Author Name", path: "author.name" },
          { header: "Post Content", path: "content" },
          { header: "Source Post ID", path: "sourcePostId" },
        ],
      },
      sampleItems
    );
    assert.equal(out.output.headersWritten, true);
    assert.equal(store.grid[1][2], "facebook:1");
  });

  console.log(`\nM10.3.18 checks passed: ${passed}`);
  console.log(process.exitCode ? "M10.3.18 FAIL" : "M10.3.18 PASS (offline)");
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
