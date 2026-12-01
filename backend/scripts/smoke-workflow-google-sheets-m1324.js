/**
 * M13.2.4 — Sheets header replace/insert, matchColumn path resolution, updateRows.
 * Offline mocked Google Sheets — no live writes.
 */
const assert = require("node:assert/strict");
const { withGoogleOAuthTestHooks } = require("../services/googleOAuth.service");
const {
  executeGoogleNode,
  classifySheetHeaderState,
  rowLooksLikeHeaders,
} = require("../services/workflowGoogleNodes.service");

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

const makeStore = (initial = []) => {
  const grid = initial.map((r) => [...r]);
  const transport = async (url, opts) => {
    const method = String(opts?.method || "GET").toUpperCase();
    let body = opts?.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }
    if (/oauth2/.test(url)) {
      return {
        ok: true,
        status: 200,
        body: { access_token: "t", expires_in: 3600, token_type: "Bearer" },
      };
    }
    if (method === "GET" && !/\/values\//.test(String(url))) {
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
    if (method === "POST" && /:batchUpdate/.test(String(url))) {
      return { ok: true, status: 200, body: { replies: [] } };
    }
    if (method === "GET") {
      return { ok: true, status: 200, body: { values: grid.map((r) => [...r]) } };
    }
    if (method === "PUT") {
      const values = body?.values || [];
      const valuesSeg = String(url).split("/values/")[1] || "";
      const rangePart = decodeURIComponent(valuesSeg.split("?")[0] || "");
      const rowMatch =
        rangePart.match(/!A(\d+)/i) || rangePart.match(/^A(\d+)/i);
      let updatedRange = rangePart.includes("!")
        ? rangePart
        : `Sheet1!${rangePart}`;
      if (values.length > 1 && /!A1:/i.test(rangePart)) {
        // Full-range rewrite (legacy header insert tests)
        for (let i = 0; i < values.length; i += 1) grid[i] = [...values[i]];
        grid.length = Math.max(grid.length, values.length);
      } else if (rowMatch) {
        const idx = Number(rowMatch[1]) - 1;
        for (let r = 0; r < values.length; r += 1) {
          grid[idx + r] = [...(values[r] || [])];
        }
      } else if (values[0]) {
        grid[0] = [...values[0]];
      }
      return {
        ok: true,
        status: 200,
        body: { updatedCells: 1, updatedRange },
      };
    }
    if (method === "POST" && /:append/.test(url)) {
      // Legacy mock only — production write path uses explicit PUT (M13.2.5).
      for (const r of body?.values || []) grid.push([...r]);
      return {
        ok: true,
        status: 200,
        body: { updates: { updatedRange: `Sheet1!A${grid.length}` } },
      };
    }
    return { ok: true, status: 200, body: {} };
  };
  return { grid, transport };
};

const cred = {
  id: "c1",
  workspaceId: "ws1",
  type: "google_sheets",
  config: { connected: true },
  secret: {
    accessToken: "a",
    refreshToken: "r",
    expiryMs: Date.now() + 60000,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  },
};

const mappings = [
  { header: "Lead Name", path: "author.name", source: "field" },
  { header: "LinkedIn Post URL", path: "sourcePostUrl", source: "field" },
  { header: "Designation", path: "author.headline", source: "field" },
];

(async () => {
  console.log("\nM13.2.4 Google Sheets header + matchColumn");

  await check("M1324-1 rowLooksLikeHeaders heuristic", () => {
    assert.equal(rowLooksLikeHeaders(["Lead Name", "Designation"]), true);
    assert.equal(
      rowLooksLikeHeaders(["https://linkedin.com/posts/x", "Need SEO"]),
      false
    );
  });

  await check("M1324-2 Header Row enabled replaces mismatched title row", async () => {
    const store = makeStore([["Old Col A", "Old Col B", "Old Col C"]]);
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        const out = await executeGoogleNode(
          {
            type: "googleSheets",
            data: {
              credentialId: cred.id,
              operation: "appendRows",
              spreadsheetId: "ss",
              sheetName: "Sheet1",
              hasHeaderRow: true,
              columnMappings: mappings,
            },
          },
          {
            inputItems: [
              {
                json: {
                  author: { name: "Ada", headline: "VP" },
                  sourcePostUrl: "https://www.linkedin.com/posts/ada-1",
                },
              },
            ],
            workspaceId: "ws1",
          }
        );
        assert.equal(store.grid[0][0], "Lead Name");
        assert.equal(out.output.appended, 1);
        assert.ok(store.grid.length >= 2);
      }
    );
  });

  await check("M1324-3 matchColumn resolves canonical path sourcePostUrl", async () => {
    const store = makeStore([
      ["Lead Name", "LinkedIn Post URL", "Designation"],
      ["Ada", "https://www.linkedin.com/posts/ada-1", "Old"],
    ]);
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        const out = await executeGoogleNode(
          {
            type: "googleSheets",
            data: {
              credentialId: cred.id,
              operation: "appendOrUpdateRows",
              spreadsheetId: "ss",
              sheetName: "Sheet1",
              hasHeaderRow: true,
              matchColumn: "sourcePostUrl",
              overwriteEmptyOnUpdate: false,
              columnMappings: mappings,
            },
          },
          {
            inputItems: [
              {
                json: {
                  author: { name: "Ada", headline: "VP Marketing" },
                  sourcePostUrl: "https://www.linkedin.com/posts/ada-1",
                },
              },
            ],
            workspaceId: "ws1",
          }
        );
        assert.equal(out.output.updated, 1);
        assert.equal(store.grid[1][2], "VP Marketing");
      }
    );
  });

  await check("M1324-4 updateRows requires matchColumn and does not append", async () => {
    const store = makeStore([
      ["Lead Name", "LinkedIn Post URL", "Designation"],
      ["Ada", "https://www.linkedin.com/posts/ada-1", "Old"],
    ]);
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        await assert.rejects(
          () =>
            executeGoogleNode(
              {
                type: "googleSheets",
                data: {
                  credentialId: cred.id,
                  operation: "updateRows",
                  spreadsheetId: "ss",
                  sheetName: "Sheet1",
                  columnMappings: mappings,
                },
              },
              { inputItems: [{ json: { sourcePostUrl: "x" } }], workspaceId: "ws1" }
            ),
          /matchColumn is required/i
        );

        const out = await executeGoogleNode(
          {
            type: "googleSheets",
            data: {
              credentialId: cred.id,
              operation: "updateRows",
              spreadsheetId: "ss",
              sheetName: "Sheet1",
              matchColumn: "LinkedIn Post URL",
              columnMappings: mappings,
              overwriteEmptyOnUpdate: false,
            },
          },
          {
            inputItems: [
              {
                json: {
                  author: { name: "New", headline: "CTO" },
                  sourcePostUrl: "https://www.linkedin.com/posts/new-only",
                },
              },
            ],
            workspaceId: "ws1",
          }
        );
        assert.equal(out.output.appended, 0);
        assert.ok(out.output.skipped >= 1);
        assert.equal(store.grid.length, 2);
      }
    );
  });

  await check("M1324-5 classify still detects matching headers", () => {
    assert.equal(
      classifySheetHeaderState({
        values: [["Lead Name", "LinkedIn Post URL"]],
        expectedHeaders: ["Lead Name"],
        hasHeaderRow: true,
      }).kind,
      "headers"
    );
  });

  await check("M1324-6 data-like row1 does not insert/shift (M13.2.4A)", async () => {
    const store = makeStore([
      ["https://www.linkedin.com/posts/x", "Need SEO agency"],
    ]);
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        await assert.rejects(
          () =>
            executeGoogleNode(
              {
                type: "googleSheets",
                data: {
                  credentialId: cred.id,
                  operation: "appendRows",
                  spreadsheetId: "ss",
                  sheetName: "Sheet1",
                  hasHeaderRow: true,
                  columnMappings: mappings,
                },
              },
              {
                inputItems: [
                  {
                    json: {
                      author: { name: "Ada", headline: "VP" },
                      sourcePostUrl: "https://www.linkedin.com/posts/ada-1",
                    },
                  },
                ],
                workspaceId: "ws1",
              }
            ),
          /will not insert a header row/i
        );
        assert.equal(store.grid.length, 1);
        assert.match(String(store.grid[0][0]), /linkedin\.com\/posts\/x/);
      }
    );
  });

  await check("M1324-8 mismatched headers with data are not auto-replaced", async () => {
    const store = makeStore([
      ["Old Col A", "Old Col B", "Old Col C"],
      ["Ada", "https://www.linkedin.com/posts/ada-1", "VP"],
    ]);
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        await assert.rejects(
          () =>
            executeGoogleNode(
              {
                type: "googleSheets",
                data: {
                  credentialId: cred.id,
                  operation: "appendRows",
                  spreadsheetId: "ss",
                  sheetName: "Sheet1",
                  hasHeaderRow: true,
                  columnMappings: mappings,
                },
              },
              {
                inputItems: [
                  {
                    json: {
                      author: { name: "Bob", headline: "CTO" },
                      sourcePostUrl: "https://www.linkedin.com/posts/bob-1",
                    },
                  },
                ],
                workspaceId: "ws1",
              }
            ),
          /will not rename or replace headers/i
        );
        assert.equal(store.grid[0][0], "Old Col A");
        assert.equal(store.grid.length, 2);
      }
    );
  });

  await check("M1324-7 Header Row disabled leaves existing row1 untouched", async () => {
    const store = makeStore([
      ["Lead Name", "LinkedIn Post URL", "Designation"],
      ["Ada", "https://www.linkedin.com/posts/ada-1", "VP"],
    ]);
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        const out = await executeGoogleNode(
          {
            type: "googleSheets",
            data: {
              credentialId: cred.id,
              operation: "appendRows",
              spreadsheetId: "ss",
              sheetName: "Sheet1",
              hasHeaderRow: false,
              columnMappings: mappings,
            },
          },
          {
            inputItems: [
              {
                json: {
                  author: { name: "Bob", headline: "CTO" },
                  sourcePostUrl: "https://www.linkedin.com/posts/bob-1",
                },
              },
            ],
            workspaceId: "ws1",
          }
        );
        assert.equal(store.grid[0][0], "Lead Name");
        assert.equal(out.output.appended, 1);
        assert.equal(store.grid.length, 3);
      }
    );
  });

  console.log(`\nM13.2.4 Sheets: ${passed} checks passed`);
  if (!process.exitCode) console.log("M13.2.4 SHEETS PASS");
  else console.error("M13.2.4 SHEETS FAIL");
  process.exit(process.exitCode || 0);
})();
