/**
 * M10.3.16 — Google Sheets automatic header creation (offline mocks).
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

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

const mappings = [
  { header: "Author Name", path: "author.name" },
  { header: "Post Content", path: "content" },
  { header: "Source Post ID", path: "sourcePostId" },
];

const sampleItems = [
  {
    json: {
      sourcePostId: "urn:li:activity:111",
      content: "Looking for an SEO agency",
      author: { name: "Oryntic Labs" },
      _meta: { provider: "linkedin_lead_discovery" },
    },
  },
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
                title: "Leads",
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
      const values = Array.isArray(body?.values) ? body.values : [];
      const valuesSeg = String(u).split("/values/")[1] || "";
      const rangePart = decodeURIComponent(valuesSeg.split("?")[0] || "");
      const m = rangePart.match(/!A(\d+)/i) || rangePart.match(/^A(\d+)/i);
      const startIdx = m ? Number(m[1]) - 1 : 0;
      // Header-only rewrite of A1:… when explicitly starting at row 1 with one row,
      // or legacy multi-row insert-from-top when range begins at A1 and covers rewrite.
      if (values.length > 1 && startIdx === 0 && /!A1:/i.test(rangePart)) {
        for (let i = 0; i < values.length; i += 1) {
          grid[i] = [...(values[i] || [])];
        }
        grid.length = Math.max(grid.length, values.length);
      } else {
        for (let i = 0; i < values.length; i += 1) {
          grid[startIdx + i] = [...(values[i] || [])];
        }
      }
      return {
        ok: true,
        status: 200,
        body: {
          updatedCells: values.reduce((n, r) => n + (r?.length || 0), 0),
          updatedRange: rangePart.includes("!")
            ? rangePart
            : `Leads!${rangePart}`,
        },
      };
    }
    if (method === "POST" && /:append/.test(u)) {
      const rows = body?.values || [];
      for (const r of rows) grid.push([...r]);
      return {
        ok: true,
        status: 200,
        body: { updates: { updatedRange: `Leads!A${grid.length}` } },
      };
    }
    return { ok: true, status: 200, body: {} };
  };
  return { grid, calls, transport };
};

(async () => {
  console.log("\nM10.3.16 Google Sheets automatic headers");

  const { withGoogleOAuthTestHooks } = require("../services/googleOAuth.service");
  const googleNodes = () => require("../services/workflowGoogleNodes.service");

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
              sheetName: "Leads",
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

  await check("M10316-1 Empty sheet + mapping writes headers then data", async () => {
    const store = makeSheetStore([]);
    const out = await run(
      store,
      { operation: "appendRows", columnMappings: mappings },
      sampleItems
    );
    assert.equal(out.output.headersWritten, true);
    assert.equal(store.grid[0][0], "Author Name");
    assert.equal(store.grid[0][2], "Source Post ID");
    assert.equal(store.grid[1][0], "Oryntic Labs");
    assert.equal(store.grid[1][2], "urn:li:activity:111");
    assert.ok(!String(store.grid[0]).includes("_meta"));
  });

  await check("M10316-2 Existing headers append data only", async () => {
    const store = makeSheetStore([
      ["Author Name", "Post Content", "Source Post ID"],
      ["Existing", "Old", "urn:li:activity:000"],
    ]);
    const out = await run(
      store,
      { operation: "appendRows", columnMappings: mappings },
      sampleItems
    );
    assert.equal(out.output.headersWritten, false);
    assert.equal(store.grid[0][0], "Author Name");
    assert.equal(store.grid.length, 3);
    assert.equal(store.grid[1][0], "Existing");
  });

  await check("M10316-3 Repeated execution does not duplicate headers", async () => {
    const store = makeSheetStore([]);
    await run(store, { operation: "appendRows", columnMappings: mappings }, sampleItems);
    await run(store, { operation: "appendRows", columnMappings: mappings }, sampleItems);
    const headerPuts = store.calls.filter(
      (c) => c.method === "PUT" && /A1/i.test(decodeURIComponent(c.url))
    );
    assert.equal(headerPuts.length, 1);
    assert.equal(store.grid[0][0], "Author Name");
    assert.equal(store.grid.length, 3);
  });

  await check("M10316-4 Auto mapping derives field names, skips _ keys", () => {
    const { deriveWriteHeaders } = googleNodes();
    const headers = deriveWriteHeaders(sampleItems, [], null);
    assert.ok(headers.includes("sourcePostId"));
    assert.ok(headers.includes("content"));
    assert.ok(!headers.includes("_meta"));
  });

  await check("M10316-5 Append or Update on empty sheet seeds headers", async () => {
    const store = makeSheetStore([]);
    const out = await run(
      store,
      {
        operation: "appendOrUpdateRows",
        matchColumn: "Source Post ID",
        columnMappings: mappings,
      },
      sampleItems
    );
    assert.equal(out.output.headersWritten, true);
    assert.equal(out.output.appended, 1);
    assert.equal(store.grid[0][2], "Source Post ID");
  });

  await check("M10316-6 Duplicate prevention after headers exist", async () => {
    const store = makeSheetStore([
      ["Author Name", "Post Content", "Source Post ID", "Notes"],
      ["Old", "Old body", "urn:li:activity:111", "keep"],
    ]);
    const out = await run(
      store,
      {
        operation: "appendOrUpdateRows",
        matchColumn: "Source Post ID",
        columnMappings: mappings,
      },
      [
        {
          json: {
            sourcePostId: "urn:li:activity:111",
            content: "Updated",
            author: { name: "Oryntic Labs" },
          },
        },
      ]
    );
    assert.equal(out.output.updated, 1);
    assert.equal(out.output.appended, 0);
    assert.equal(store.grid[1][3], "keep");
    assert.equal(store.grid.length, 2);
  });

  await check("M10316-7 Concurrent appends write headers once", async () => {
    const store = makeSheetStore([]);
    const nodeData = {
      credentialId: "c1",
      spreadsheetId: "ss1",
      sheetName: "Leads",
      range: "A:Z",
      hasHeaderRow: true,
      operation: "appendRows",
      columnMappings: mappings,
    };
    await withGoogleOAuthTestHooks(
      {
        transport: store.transport,
        credentialResolver: async () => cred,
      },
      () =>
        Promise.all([
          googleNodes().runSheets(
            { data: nodeData },
            { workspaceId: "w1" },
            null,
            sampleItems
          ),
          googleNodes().runSheets(
            { data: nodeData },
            { workspaceId: "w1" },
            null,
            [
              {
                json: {
                  sourcePostId: "urn:li:activity:222",
                  content: "Second",
                  author: { name: "Bhairava" },
                },
              },
            ]
          ),
        ])
    );
    const headerPuts = store.calls.filter(
      (c) => c.method === "PUT" && /A1/i.test(decodeURIComponent(c.url))
    );
    assert.equal(headerPuts.length, 1);
    assert.equal(store.grid[0][0], "Author Name");
    assert.ok(store.grid.length >= 3);
  });

  await check("M10316-8 Empty input still skips headers and rows", async () => {
    const store = makeSheetStore([]);
    const out = await run(
      store,
      { operation: "appendRows", columnMappings: mappings },
      []
    );
    assert.equal(out.output.skippedEmpty, true);
    assert.equal(store.grid.length, 0);
    assert.equal(store.calls.length, 0);
  });

  await check("M10316-9 Data without headers refuses silent insert (M13.2.4A)", async () => {
    // Row 1 looks like data (URL) — must not shift rows; reject until headers exist.
    const store = makeSheetStore([["https://example.com/post", "some body text"]]);
    await assert.rejects(
      () =>
        run(
          store,
          { operation: "appendRows", columnMappings: mappings, hasHeaderRow: true },
          sampleItems
        ),
      (err) =>
        err &&
        err.code === "GOOGLE_SHEETS_HEADERS" &&
        /will not insert a header row/i.test(String(err.message || ""))
    );
    assert.equal(store.grid.length, 1);
    assert.equal(store.grid[0][0], "https://example.com/post");
  });

  await check("M10316-10 classify empty vs headers", () => {
    const { classifySheetHeaderState } = googleNodes();
    assert.equal(
      classifySheetHeaderState({
        values: [],
        expectedHeaders: ["Author Name"],
        hasHeaderRow: true,
      }).kind,
      "empty"
    );
    assert.equal(
      classifySheetHeaderState({
        values: [["Author Name", "Post Content"]],
        expectedHeaders: ["Author Name"],
        hasHeaderRow: true,
      }).kind,
      "headers"
    );
  });

  await check("M10316-11 No LinkedIn-specific headers in Sheets executor", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../services/workflowGoogleNodes.service.js"),
      "utf8"
    );
    assert.doesNotMatch(src, /linkedin_lead_discovery/);
    assert.match(src, /GOOGLE_SHEETS_HEADERS/);
    assert.match(src, /withSheetWriteLock/);
  });

  console.log(`\nM10.3.16 checks passed: ${passed}`);
  console.log(process.exitCode ? "M10.3.16 FAIL" : "M10.3.16 PASS (offline)");
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
