/**
 * M13.2.5 — Prod-shaped Sheets append alignment, gap handling, no generic headers,
 * duplicate match safety (offline mocked Google Sheets).
 */
const assert = require("node:assert/strict");
const { withGoogleOAuthTestHooks } = require("../services/googleOAuth.service");
const {
  executeGoogleNode,
  findLastOccupiedRowIndex,
  sanitizeSheetHeaders,
  parseA1Range,
  summarizeHeaderCompatibility,
  isSyntheticHeaderLabel,
} = require("../services/workflowGoogleNodes.service");
const { pickProfileRow } = require("../services/dataEnrichment/apifyBatch");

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

const HEADERS_21 = [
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
  "Status",
];

const mappings = HEADERS_21.slice(0, 20).map((header, i) => {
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

const makeStore = (initial = [], capacity = { rowCount: 10000, columnCount: 100 }) => {
  const grid = initial.map((r) => [...r]);
  const calls = [];
  let rowCount = Number(capacity.rowCount) || 10000;
  let columnCount = Number(capacity.columnCount) || 100;
  const sheetTitle = capacity.title || "Sheet1";
  const sheetId = capacity.sheetId == null ? 0 : Number(capacity.sheetId);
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
    calls.push({ method, url, body });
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
                sheetId,
                title: sheetTitle,
                gridProperties: { rowCount, columnCount },
              },
            },
          ],
        },
      };
    }
    if (method === "POST" && /:batchUpdate/.test(String(url))) {
      for (const req of body?.requests || []) {
        const ad = req?.appendDimension;
        if (!ad) continue;
        if (String(ad.dimension).toUpperCase() === "ROWS") {
          rowCount += Number(ad.length) || 0;
        }
        if (String(ad.dimension).toUpperCase() === "COLUMNS") {
          columnCount += Number(ad.length) || 0;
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
      const parsed = parseA1Range(rangePart.includes("!") ? rangePart : `X!${rangePart}`);
      const startRow = parsed ? parsed.startRow - 1 : 0;
      const startCol = parsed ? parsed.startCol : 0;
      for (let r = 0; r < values.length; r += 1) {
        const abs = startRow + r;
        if (!grid[abs]) grid[abs] = [];
        const row = values[r] || [];
        for (let c = 0; c < row.length; c += 1) {
          grid[abs][startCol + c] = row[c];
        }
      }
      const endCol = columnLetter(startCol + Math.max(0, (values[0] || []).length - 1));
      const updatedRange = `Sheet1!${columnLetter(startCol)}${startRow + 1}:${endCol}${startRow + values.length}`;
      return {
        ok: true,
        status: 200,
        body: { updatedRange, updatedCells: values.length },
      };
    }
    if (method === "POST" && /:append/.test(url)) {
      // Legacy path — tests should not hit this after M13.2.5.
      throw new Error("values.append must not be used for table writes (M13.2.5)");
    }
    return { ok: true, status: 200, body: {} };
  };
  return { grid, transport, calls };
};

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

const buildProdShapedGrid = () => {
  const grid = [];
  grid[0] = [...HEADERS_21];
  for (let i = 1; i <= 29; i += 1) {
    const row = Array(21).fill("");
    row[0] = `Lead ${i}`;
    row[14] = `https://www.linkedin.com/posts/orig-${i}`;
    row[20] = i % 2 === 0 ? "Open" : "";
    grid[i] = row;
  }
  // Sparse rows 31-35 (0-based 30-34)
  grid[30] = ["Sparse", "", "", "", "", "", "", "", "", "", "", "", "", "", "https://www.linkedin.com/posts/sparse-1"];
  // Large empty gap 36-1002 → leave undefined / empty
  for (let i = 35; i < 1002; i += 1) grid[i] = [];
  // Historical block at 1003 (0-based 1002)
  for (let i = 0; i < 5; i += 1) {
    const row = Array(21).fill("");
    row[0] = `Hist ${i}`;
    row[14] = `https://www.linkedin.com/posts/hist-${i}`;
    grid[1002 + i] = row;
  }
  // Correct block ending ~1145 (0-based 1144)
  for (let i = 0; i < 13; i += 1) {
    const row = Array(21).fill("");
    row[0] = `Aligned ${i}`;
    row[14] = `https://www.linkedin.com/posts/batch-a-${i}`;
    grid[1132 + i] = row;
  }
  // Misaligned block starting at column T (index 19) — orphaned from bad append
  for (let i = 0; i < 13; i += 1) {
    const row = Array(44).fill("");
    row[19] = `ShiftT ${i}`;
    row[33] = `https://www.linkedin.com/posts/batch-a-${i}`; // AH-like
    grid[1145 + i] = row;
  }
  return grid;
};

(async () => {
  console.log("\nM13.2.5 Google Sheets alignment + enrichment match helpers");

  await check("M1325-1 findLastOccupiedRowIndex ignores empty gap", () => {
    const values = [[...HEADERS_21], ["a"], ...Array.from({ length: 50 }, () => []), ["tail"]];
    assert.equal(findLastOccupiedRowIndex(values), values.length - 1);
    assert.equal(findLastOccupiedRowIndex([[], [], []]), -1);
  });

  await check("M1325-2 sanitizeSheetHeaders never invents Column N", () => {
    const h = sanitizeSheetHeaders([
      "Lead Name",
      "LinkedIn Post URL",
      "",
      "",
      "col22",
    ]);
    assert.equal(h.includes("col22"), true); // preserved if present as real cell text
    assert.equal(isSyntheticHeaderLabel("col22"), true);
    assert.equal(isSyntheticHeaderLabel("Column 22"), true);
    assert.equal(isSyntheticHeaderLabel("LinkedIn Post URL"), false);
    const trimmed = sanitizeSheetHeaders(["A", "B", "", ""]);
    assert.deepEqual(trimmed, ["A", "B"]);
  });

  await check("M1325-3 header compatibility summary", () => {
    const summary = summarizeHeaderCompatibility(
      [...HEADERS_21, "", "Column 22"],
      HEADERS_21.slice(0, 20)
    );
    assert.equal(summary.configuredHeaderCount, 20);
    assert.ok(summary.matchedHeaders.length >= 20);
    assert.ok(summary.syntheticHeaders.length >= 1);
  });

  await check("M1325-4 append after gap stays on column A (no values.append)", async () => {
    const store = makeStore(buildProdShapedGrid());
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
              columnMappings: mappings,
            },
          },
          {
            inputItems: [
              {
                json: {
                  author: { name: "New Lead", headline: "CTO" },
                  sourcePostUrl: "https://www.linkedin.com/posts/new-unique-1",
                  sourcePlatform: "linkedin",
                  content: "Need SEO",
                },
              },
            ],
            workspaceId: "ws1",
          }
        );
        assert.equal(out.output.writeMode, "explicit_put_after_last_occupied");
        const parsed = parseA1Range(out.output.updatedRange);
        assert.ok(parsed, "updatedRange parseable");
        assert.equal(parsed.startCol, 0, "must start at column A");
        assert.ok(parsed.startRow > 1145, `expected after last occupied, got ${parsed.startRow}`);
        assert.ok(
          !store.calls.some((c) => /:append/.test(c.url)),
          "must not call values.append"
        );
        // Written row starts with Lead Name in col A
        const row = store.grid[parsed.startRow - 1];
        assert.equal(row[0], "New Lead");
        assert.equal(row[14], "https://www.linkedin.com/posts/new-unique-1");
      }
    );
  });

  await check("M1325-5 appendOrUpdate updates existing; no duplicate for same URL", async () => {
    const store = makeStore(buildProdShapedGrid());
    // Clear misaligned duplicates of batch-a-0 so key is unique in intended cols
    for (let i = 1145; i < 1158; i += 1) store.grid[i] = [];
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
                  author: { name: "Aligned 0 Updated", headline: "VP" },
                  sourcePostUrl: "https://www.linkedin.com/posts/batch-a-0",
                  sourcePlatform: "linkedin",
                },
              },
            ],
            workspaceId: "ws1",
          }
        );
        assert.equal(out.output.updated, 1);
        assert.equal(out.output.appended, 0);
        assert.equal(store.grid[1132][0], "Aligned 0 Updated");
      }
    );
  });

  await check("M1325-6 ambiguous duplicate keys skip (no append)", async () => {
    const store = makeStore([
      [...HEADERS_21],
      (() => {
        const r = Array(21).fill("");
        r[0] = "A";
        r[14] = "https://www.linkedin.com/posts/dup";
        return r;
      })(),
      (() => {
        const r = Array(21).fill("");
        r[0] = "B";
        r[14] = "https://www.linkedin.com/posts/dup";
        return r;
      })(),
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
              columnMappings: mappings,
              overwriteEmptyOnUpdate: false,
            },
          },
          {
            inputItems: [
              {
                json: {
                  author: { name: "C" },
                  sourcePostUrl: "https://www.linkedin.com/posts/dup",
                },
              },
            ],
            workspaceId: "ws1",
          }
        );
        assert.equal(out.output.appended, 0);
        assert.equal(out.output.updated, 0);
        assert.ok(out.output.skipped >= 1);
        assert.equal(store.grid.length, 3);
      }
    );
  });

  await check("M1325-7 pickProfileRow does not bind unrelated multi-row fallback", () => {
    const row = pickProfileRow(
      [
        {
          source: "profile-detail",
          publicIdentifier: "other-person",
          url: "https://www.linkedin.com/in/other-person",
          headline: "CEO",
        },
        {
          source: "profile-detail",
          publicIdentifier: "target-person",
          url: "https://www.linkedin.com/in/target-person",
          headline: "CTO",
        },
      ],
      "https://www.linkedin.com/in/target-person"
    );
    assert.equal(row.publicIdentifier, "target-person");
    const none = pickProfileRow(
      [
        {
          source: "profile-detail",
          publicIdentifier: "other-person",
          url: "https://www.linkedin.com/in/other-person",
        },
      ],
      "https://www.linkedin.com/in/missing-person"
    );
    assert.equal(none, null);
  });

  await check("M1325-8 same-batch duplicate match keys skip second row", async () => {
    const store = makeStore([
      [...HEADERS_21],
      (() => {
        const r = Array(21).fill("");
        r[0] = "Existing";
        r[14] = "https://www.linkedin.com/posts/keep";
        return r;
      })(),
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
              matchColumn: "LinkedIn Post URL",
              columnMappings: mappings,
              overwriteEmptyOnUpdate: false,
            },
          },
          {
            inputItems: [
              {
                json: {
                  author: { name: "A" },
                  sourcePostUrl: "https://www.linkedin.com/posts/new-batch-dup",
                },
              },
              {
                json: {
                  author: { name: "B" },
                  sourcePostUrl: "https://www.linkedin.com/posts/new-batch-dup",
                },
              },
            ],
            workspaceId: "ws1",
          }
        );
        assert.equal(out.output.appended, 1);
        assert.equal(out.output.skipped, 1);
        const reasons = out.output.writeSummary?.skipReasons || [];
        assert.ok(reasons.includes("duplicate_match_key_in_batch"));
      }
    );
  });

  await check("M1325-9 custom range starting at C is respected", async () => {
    const {
      resolveRangeStartColIndex,
    } = require("../services/workflowGoogleNodes.service");
    assert.equal(resolveRangeStartColIndex("A:Z"), 0);
    assert.equal(resolveRangeStartColIndex("C:Z"), 2);
    assert.equal(resolveRangeStartColIndex("Sheet1!B2:D10"), 1);
  });

  await check("M1325-10 fixture profile maps designation/location/company URL", () => {
    const {
      mapProfile,
      pickCurrentCompany,
    } = require("../services/dataEnrichment/providers/apify");
    const fixture = require("./fixtures/data-enrichment-m132.json");
    const mapped = mapProfile(
      fixture.apifyProfile,
      "https://www.linkedin.com/in/neha-kapoor"
    );
    assert.equal(mapped.status, "matched");
    assert.equal(mapped.patch["author.headline"], "VP Marketing at BrightCart");
    assert.equal(mapped.patch["author.location"], "Mumbai, India");
    assert.equal(mapped.patch["author.company"], "BrightCart");
    assert.equal(
      mapped.patch["company.linkedinUrl"],
      "https://www.linkedin.com/company/brightcart"
    );
    const cur = pickCurrentCompany(fixture.apifyProfile);
    assert.ok(cur.companyUrl, "harvest source companyUrl present on fixture");
  });

  console.log(`\nM13.2.5 Sheets: ${passed} checks passed`);
  if (!process.exitCode) console.log("M13.2.5 SHEETS PASS");
  else console.error("M13.2.5 SHEETS FAIL");
  process.exit(process.exitCode || 0);
})();
