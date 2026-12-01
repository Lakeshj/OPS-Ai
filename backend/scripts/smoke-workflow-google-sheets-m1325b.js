/**
 * M13.2.5B — Grid capacity expansion before explicit Sheets PUT.
 * Reproduces prod: rowCount 1176, lastOccupied 1175, append 12 → A1177:T1188.
 * Offline mocked Google Sheets — no live Google/Apify.
 */
const assert = require("node:assert/strict");
const { withGoogleOAuthTestHooks, sanitizeGoogleError } = require("../services/googleOAuth.service");
const {
  executeGoogleNode,
  findLastOccupiedRowIndex,
  parseA1Range,
  ensureSheetGridCapacity,
  appendRowsAtTableEnd,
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

const HEADERS_20 = [
  "Lead Name",
  "Designation",
  "Profile URL",
  "Company Name",
  "Company Website",
  "Company LinkedIn URL",
  "Work Email",
  "Contact Number",
  "Location",
  "Industry",
  "Employee Size",
  "Founded Year",
  "Annual Turnover",
  "Company Description",
  "LinkedIn Post URL",
  "Published At",
  "Matched Categories",
  "Post Content",
  "Budget",
  "Source Platform",
];

const mappings = HEADERS_20.map((header, i) => {
  const paths = [
    "author.name",
    "author.headline",
    "author.profileUrl",
    "author.company",
    "company.website",
    "company.linkedinUrl",
    "contact.workEmail",
    "contact.phone",
    "author.location",
    "company.industry",
    "company.employeeSize",
    "company.foundedYear",
    "company.annualTurnover",
    "company.description",
    "sourcePostUrl",
    "publishedAt",
    "matchedCategories",
    "content",
    "requirement.budget",
    "sourcePlatform",
  ];
  return { header, path: paths[i], source: "field" };
});

const columnLetter = (index) => {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || "A";
};

const makeCapacityStore = ({
  initial = [],
  rowCount = 1176,
  columnCount = 44,
  title = "Sales BD 2026",
  sheetId = 0,
  failExpand = false,
  protectedExpand = false,
} = {}) => {
  const grid = initial.map((r) => [...r]);
  const calls = [];
  let rows = Number(rowCount);
  let cols = Number(columnCount);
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
    calls.push({ method, url: String(url), body });
    if (/oauth2/.test(String(url))) {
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
                sheetId,
                title,
                gridProperties: { rowCount: rows, columnCount: cols },
              },
            },
          ],
        },
      };
    }
    if (method === "POST" && /:batchUpdate/.test(String(url))) {
      if (protectedExpand) {
        return {
          ok: false,
          status: 403,
          body: {
            error: {
              code: 403,
              message: "You are trying to edit a protected cell or object.",
              status: "PERMISSION_DENIED",
              errors: [{ reason: "protectedRange", message: "protected" }],
            },
          },
        };
      }
      if (failExpand) {
        return {
          ok: false,
          status: 400,
          body: {
            error: {
              code: 400,
              message: "Unable to append dimension; spreadsheet capacity limit.",
              status: "INVALID_ARGUMENT",
              errors: [{ reason: "badRequest", message: "capacity" }],
            },
          },
        };
      }
      for (const req of body?.requests || []) {
        const ad = req?.appendDimension;
        if (!ad) continue;
        assert.equal(Number(ad.sheetId), sheetId);
        if (String(ad.dimension).toUpperCase() === "ROWS") {
          rows += Number(ad.length) || 0;
        }
        if (String(ad.dimension).toUpperCase() === "COLUMNS") {
          cols += Number(ad.length) || 0;
        }
      }
      return { ok: true, status: 200, body: { replies: [] } };
    }
    if (method === "GET") {
      return { ok: true, status: 200, body: { values: grid.map((r) => [...r]) } };
    }
    if (method === "PUT") {
      const values = body?.values || [];
      const valuesSeg = String(url).split("/values/")[1] || "";
      const rangePart = decodeURIComponent(valuesSeg.split("?")[0] || "");
      const parsed = parseA1Range(
        rangePart.includes("!") ? rangePart : `${title}!${rangePart}`
      );
      const startRow = parsed ? parsed.startRow - 1 : 0;
      const startCol = parsed ? parsed.startCol : 0;
      const endRow1 = startRow + values.length;
      const endCol1 = startCol + Math.max(0, (values[0] || []).length);
      if (endRow1 > rows || endCol1 > cols) {
        return {
          ok: false,
          status: 400,
          body: {
            error: {
              code: 400,
              message: `Range [${title}!${columnLetter(startCol)}${startRow + 1}:${columnLetter(endCol1 - 1)}${endRow1}] exceeds grid limits. Max rows: ${rows}, max columns: ${cols}`,
              status: "INVALID_ARGUMENT",
              errors: [
                {
                  reason: "badRequest",
                  message: "Range exceeds grid limits",
                },
              ],
            },
          },
        };
      }
      for (let r = 0; r < values.length; r += 1) {
        const abs = startRow + r;
        if (!grid[abs]) grid[abs] = [];
        const row = values[r] || [];
        for (let c = 0; c < row.length; c += 1) {
          grid[abs][startCol + c] = row[c];
        }
      }
      const updatedRange = `${title}!${columnLetter(startCol)}${startRow + 1}:${columnLetter(
        startCol + Math.max(0, (values[0] || []).length - 1)
      )}${startRow + values.length}`;
      return {
        ok: true,
        status: 200,
        body: { updatedRange, updatedCells: values.length, updatedRows: values.length },
      };
    }
    if (method === "POST" && /:append/.test(String(url))) {
      throw new Error("values.append must not be used for table writes (M13.2.5B)");
    }
    return { ok: true, status: 200, body: {} };
  };
  return {
    grid,
    calls,
    transport,
    getCapacity: () => ({ rowCount: rows, columnCount: cols }),
  };
};

const buildProdCapacityGrid = () => {
  const grid = [];
  grid[0] = [...HEADERS_20];
  // Fill through row 1176 (1-based) → last occupied index 1175
  for (let i = 1; i <= 1175; i += 1) {
    const row = Array(20).fill("");
    row[0] = `Lead ${i}`;
    row[14] = `https://www.linkedin.com/posts/existing-${i}`;
    grid[i] = row;
  }
  return grid;
};

const makeItems = (n, start = 1) =>
  Array.from({ length: n }, (_, i) => ({
    json: {
      author: { name: `New ${start + i}`, headline: "VP" },
      sourcePostUrl: `https://www.linkedin.com/posts/new-${start + i}`,
      sourcePlatform: "linkedin",
      content: "Need SEO services",
    },
  }));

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

(async () => {
  console.log("\nM13.2.5B Google Sheets grid capacity + explicit write");

  await check("M1325B-0 upstream Google grid-limit error shape", () => {
    const err = sanitizeGoogleError(
      400,
      {
        error: {
          code: 400,
          message:
            "Range [Sales BD 2026!A1177:T1188] exceeds grid limits. Max rows: 1176, max columns: 44",
          status: "INVALID_ARGUMENT",
          errors: [{ reason: "badRequest", message: "Range exceeds grid limits" }],
        },
      },
      { product: "google_sheets" }
    );
    assert.equal(err.providerStatus, 400);
    assert.equal(err.googleReason, "badRequest");
    assert.match(String(err.googleMessage), /exceeds grid limits/i);
    assert.match(String(err.message), /grid capacity/i);
    assert.doesNotMatch(
      String(err.message),
      /site URL, property ID/i,
      "must not use generic GSC/GA4 wording for Sheets"
    );

    const gsc = sanitizeGoogleError(
      400,
      { error: { message: "bad property" } },
      { product: "google_search_console" }
    );
    assert.match(String(gsc.message), /site URL, property ID/i);
  });

  await check("M1325B-1 prod case expands 12 rows before PUT A1177:T1188", async () => {
    const store = makeCapacityStore({
      initial: buildProdCapacityGrid(),
      rowCount: 1176,
      columnCount: 44,
      title: "Sales BD 2026",
    });
    assert.equal(findLastOccupiedRowIndex(store.grid), 1175);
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
              sheetName: "Sales BD 2026",
              range: "A:Z",
              hasHeaderRow: true,
              columnMappings: mappings,
            },
          },
          { inputItems: makeItems(12), workspaceId: "ws1" }
        );
        const parsed = parseA1Range(out.output.updatedRange || out.output.destRange);
        assert.ok(parsed);
        assert.equal(parsed.startCol, 0);
        assert.equal(parsed.startRow, 1177);
        assert.equal(parsed.endRow, 1188);
        assert.equal(parsed.endCol, 19); // T
        const expand = store.calls.find(
          (c) => c.method === "POST" && /:batchUpdate/.test(c.url)
        );
        assert.ok(expand, "must batchUpdate AppendDimension");
        const ad = expand.body?.requests?.[0]?.appendDimension;
        assert.equal(ad?.dimension, "ROWS");
        assert.equal(ad?.length, 12);
        assert.equal(ad?.sheetId, 0);
        assert.equal(store.getCapacity().rowCount, 1188);
        assert.ok(!store.calls.some((c) => /:append/.test(c.url)));
        assert.equal(store.grid[1176][0], "New 1");
        assert.equal(store.grid[1187][0], "New 12");
        // Preserve earlier data
        assert.equal(store.grid[1175][0], "Lead 1175");
        assert.equal(store.grid[0][0], "Lead Name");
      }
    );
  });

  await check("M1325B-2 sufficient capacity skips expansion", async () => {
    const store = makeCapacityStore({
      initial: [HEADERS_20, ["a"]],
      rowCount: 2000,
      columnCount: 44,
      title: "Sheet1",
    });
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        await executeGoogleNode(
          {
            type: "googleSheets",
            data: {
              credentialId: cred.id,
              operation: "appendRows",
              spreadsheetId: "ss",
              sheetName: "Sheet1",
              range: "A:Z",
              hasHeaderRow: true,
              columnMappings: mappings,
            },
          },
          { inputItems: makeItems(2), workspaceId: "ws1" }
        );
        assert.ok(
          !store.calls.some(
            (c) =>
              c.method === "POST" &&
              /:batchUpdate/.test(c.url) &&
              (c.body?.requests || []).some((r) => r.appendDimension)
          ),
          "must not expand when capacity is enough"
        );
        assert.equal(store.getCapacity().rowCount, 2000);
      }
    );
  });

  await check("M1325B-3 empty spreadsheet header + append", async () => {
    const store = makeCapacityStore({
      initial: [],
      rowCount: 1000,
      columnCount: 26,
      title: "Sheet1",
    });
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
              range: "A:Z",
              hasHeaderRow: true,
              autoCreateHeaders: true,
              columnMappings: mappings,
            },
          },
          { inputItems: makeItems(1), workspaceId: "ws1" }
        );
        assert.equal(store.grid[0][0], "Lead Name");
        assert.equal(store.grid[1][0], "New 1");
        assert.ok(out.output.updatedRange || out.output.destRange);
      }
    );
  });

  await check("M1325B-4 column expansion when write exceeds columnCount", async () => {
    const store = makeCapacityStore({
      initial: [["H1", "H2"]],
      rowCount: 100,
      columnCount: 2,
      title: "Sheet1",
    });
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        const cap = await ensureSheetGridCapacity({
          credentialId: cred.id,
          workspaceId: "ws1",
          spreadsheetId: "ss",
          sheet: "Sheet1",
          requiredRows: 5,
          requiredCols: 5,
          expectedRange: "Sheet1!A2:E2",
        });
        assert.equal(cap.expanded, true);
        assert.equal(cap.addedCols, 3);
        assert.equal(store.getCapacity().columnCount, 5);
      }
    );
  });

  await check("M1325B-5 custom starting column C preserves offset", async () => {
    const store = makeCapacityStore({
      initial: [
        ["", "", "Lead Name", "LinkedIn Post URL"],
        ["", "", "Old", "https://www.linkedin.com/posts/old-1"],
      ],
      rowCount: 50,
      columnCount: 10,
      title: "Sheet1",
    });
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        const result = await appendRowsAtTableEnd({
          credentialId: cred.id,
          workspaceId: "ws1",
          spreadsheetId: "ss",
          sheet: "Sheet1",
          existingValues: store.grid,
          values: [["New", "https://www.linkedin.com/posts/new-c"]],
          startColIndex: 2,
          expectedStartColIndex: 2,
          valueInputMode: "USER_ENTERED",
        });
        const parsed = parseA1Range(result.updatedRange);
        assert.equal(parsed.startCol, 2);
        assert.equal(parsed.startRow, 3);
        assert.equal(store.grid[2][2], "New");
        assert.equal(store.grid[1][2], "Old");
      }
    );
  });

  await check("M1325B-6 appendOrUpdate appends new with expansion", async () => {
    const store = makeCapacityStore({
      initial: buildProdCapacityGrid(),
      rowCount: 1176,
      columnCount: 44,
      title: "Sales BD 2026",
    });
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
              sheetName: "Sales BD 2026",
              range: "A:Z",
              hasHeaderRow: true,
              matchColumn: "LinkedIn Post URL",
              columnMappings: mappings,
            },
          },
          { inputItems: makeItems(3, 100), workspaceId: "ws1" }
        );
        assert.equal(out.output.appended, 3);
        assert.equal(out.output.updated, 0);
        const parsed = parseA1Range(out.output.updatedRange || out.output.destRange);
        assert.equal(parsed.startRow, 1177);
        assert.equal(store.getCapacity().rowCount, 1179);
      }
    );
  });

  await check("M1325B-7 grid expansion failure surfaces actionable error", async () => {
    const store = makeCapacityStore({
      initial: buildProdCapacityGrid(),
      rowCount: 1176,
      columnCount: 44,
      title: "Sales BD 2026",
      failExpand: true,
    });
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
                  sheetName: "Sales BD 2026",
                  range: "A:Z",
                  hasHeaderRow: true,
                  columnMappings: mappings,
                },
              },
              { inputItems: makeItems(12), workspaceId: "ws1" }
            ),
          (err) => {
            assert.match(String(err.message), /expand|capacity|grid|rejected/i);
            assert.doesNotMatch(String(err.message), /site URL, property ID/i);
            return true;
          }
        );
        assert.equal(store.getCapacity().rowCount, 1176, "must not shrink or fake-expand");
      }
    );
  });

  await check("M1325B-8 protected range expansion surfaces actionable error", async () => {
    const store = makeCapacityStore({
      initial: buildProdCapacityGrid(),
      rowCount: 1176,
      columnCount: 44,
      title: "Sales BD 2026",
      protectedExpand: true,
    });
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
                  sheetName: "Sales BD 2026",
                  range: "A:Z",
                  hasHeaderRow: true,
                  columnMappings: mappings,
                },
              },
              { inputItems: makeItems(2), workspaceId: "ws1" }
            ),
          (err) => {
            assert.match(String(err.message), /protect|denied|permission|expand/i);
            return true;
          }
        );
      }
    );
  });

  await check("M1325B-9 duplicate prevention still blocks re-append", async () => {
    const store = makeCapacityStore({
      initial: [
        HEADERS_20,
        [
          "Lead 1",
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
          "https://www.linkedin.com/posts/dup-1",
          "",
          "",
          "",
          "",
          "linkedin",
        ],
      ],
      rowCount: 100,
      columnCount: 44,
      title: "Sheet1",
    });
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
              range: "A:Z",
              hasHeaderRow: true,
              matchColumn: "LinkedIn Post URL",
              overwriteEmptyOnUpdate: false,
              columnMappings: mappings,
            },
          },
          {
            inputItems: [
              {
                json: {
                  author: { name: "Lead 1 Updated" },
                  sourcePostUrl: "https://www.linkedin.com/posts/dup-1",
                  sourcePlatform: "linkedin",
                },
              },
            ],
            workspaceId: "ws1",
          }
        );
        assert.equal(out.output.appended, 0);
        assert.equal(out.output.updated, 1);
        assert.equal(store.grid[1][0], "Lead 1 Updated");
        assert.equal(store.grid.length, 2);
      }
    );
  });

  await check("M1325B-10 repeated executions stay deterministic", async () => {
    const store = makeCapacityStore({
      initial: buildProdCapacityGrid(),
      rowCount: 1176,
      columnCount: 44,
      title: "Sales BD 2026",
    });
    await withGoogleOAuthTestHooks(
      { transport: store.transport, credentialResolver: async () => cred },
      async () => {
        await executeGoogleNode(
          {
            type: "googleSheets",
            data: {
              credentialId: cred.id,
              operation: "appendRows",
              spreadsheetId: "ss",
              sheetName: "Sales BD 2026",
              range: "A:Z",
              hasHeaderRow: true,
              columnMappings: mappings,
            },
          },
          { inputItems: makeItems(2, 200), workspaceId: "ws1" }
        );
        await executeGoogleNode(
          {
            type: "googleSheets",
            data: {
              credentialId: cred.id,
              operation: "appendRows",
              spreadsheetId: "ss",
              sheetName: "Sales BD 2026",
              range: "A:Z",
              hasHeaderRow: true,
              columnMappings: mappings,
            },
          },
          { inputItems: makeItems(2, 300), workspaceId: "ws1" }
        );
        assert.equal(store.grid[1176][0], "New 200");
        assert.equal(store.grid[1178][0], "New 300");
        assert.equal(store.getCapacity().rowCount, 1180);
      }
    );
  });

  console.log(`\nM13.2.5B Sheets: ${passed} checks passed`);
  if (!process.exitCode) console.log("M13.2.5B SHEETS PASS");
  else console.error("M13.2.5B SHEETS FAIL");
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
