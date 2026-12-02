/**
 * M13.2.6 safety — strict identity (no index match), date serials, formula injection,
 * enrichment completion counters (offline).
 */
const assert = require("node:assert/strict");
const {
  formatMappedValue,
  parseTimestamp,
  zonedParts,
  normalizeValueFormat,
  patternToSheetsNumberFormat,
} = require("../services/sheetsValueFormat");
const {
  parseColumnMappings,
  resolveMappedCell,
  applyMappingValueFormat,
  toSheetCell,
  collectDateNumberFormats,
} = require("../services/workflowGoogleNodes.service");
const {
  pickProfileRow,
  pickProfileRowAtIndex,
  normKey,
  createApifyLookupSession,
} = require("../services/dataEnrichment/apifyBatch");
const {
  mapProfile,
  pickCurrentCompany,
} = require("../services/dataEnrichment/providers/apify");
const fixture = require("./fixtures/data-enrichment-m132.json");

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
  console.log("\nM13.2.6 safety: identity + date serial + diagnostics");

  await check("M1326-1 original publishedAt preserved; serial for date_only", () => {
    const iso = "2026-12-01T05:05:29.813Z";
    assert.equal(parseTimestamp(iso)?.toISOString(), iso);
    const out = formatMappedValue(iso, {
      valueFormat: "date_only",
      datePattern: "DD/MM/YYYY",
      timezone: "Asia/Kolkata",
      preferSheetsSerial: true,
    });
    assert.equal(out.present, true);
    assert.equal(out.sheetsSerial, true);
    assert.equal(typeof out.value, "number");
    assert.equal(out.displayText, "01/12/2026");
    assert.equal(out.sheetsNumberFormat, "dd/mm/yyyy");
  });

  await check("M1326-2 timezone across midnight (IST) → serial + display", () => {
    const iso = "2026-11-30T20:30:00.000Z";
    const parts = zonedParts(new Date(iso), "Asia/Kolkata");
    assert.equal(parts.day, 1);
    assert.equal(parts.month, 12);
    const out = formatMappedValue(iso, {
      valueFormat: "date_only",
      datePattern: "DD/MM/YYYY",
      timezone: "Asia/Kolkata",
      preferSheetsSerial: true,
    });
    assert.equal(out.displayText, "01/12/2026");
    assert.equal(typeof out.value, "number");
  });

  await check("M1326-3 all four date patterns produce correct displayText", () => {
    const iso = "2026-12-01T05:05:29.813Z";
    const cases = [
      ["DD/MM/YYYY", "01/12/2026", "dd/mm/yyyy"],
      ["DD-MM-YYYY", "01-12-2026", "dd-mm-yyyy"],
      ["YYYY-MM-DD", "2026-12-01", "yyyy-mm-dd"],
      ["DD MMM YYYY", "01 Dec 2026", "dd mmm yyyy"],
    ];
    for (const [pattern, text, sheetFmt] of cases) {
      const out = formatMappedValue(iso, {
        valueFormat: "date_only",
        datePattern: pattern,
        timezone: "Asia/Kolkata",
        preferSheetsSerial: true,
      });
      assert.equal(out.displayText, text, pattern);
      assert.equal(out.sheetsNumberFormat, sheetFmt, pattern);
      assert.equal(typeof out.value, "number", pattern);
    }
  });

  await check("M1326-4 missing/invalid dates absent; no execution date", () => {
    assert.equal(formatMappedValue("", { valueFormat: "date_only" }).present, false);
    assert.equal(
      formatMappedValue("not-a-date", { valueFormat: "date_only" }).present,
      false
    );
  });

  await check("M1326-5 resolveMappedCell writes serial only for formatted mappings", () => {
    const formatted = resolveMappedCell(
      { publishedAt: "2026-12-01T05:05:29.813Z", content: "=HYPERLINK(\"x\")" },
      {
        header: "Post Date",
        source: "field",
        path: "publishedAt",
        valueFormat: "date_only",
        datePattern: "DD/MM/YYYY",
        timezone: "Asia/Kolkata",
      },
      "USER_ENTERED",
      {}
    );
    assert.equal(typeof formatted.value, "number");
    assert.equal(formatted.sheetsSerial, true);

    const content = resolveMappedCell(
      { content: "=HYPERLINK(\"evil\")" },
      { header: "Post Content", source: "field", path: "content" },
      "USER_ENTERED",
      {}
    );
    assert.equal(content.value, "'=HYPERLINK(\"evil\")");

    const original = resolveMappedCell(
      { publishedAt: "2026-12-01T05:05:29.813Z" },
      { header: "Published", source: "field", path: "publishedAt" },
      "USER_ENTERED",
      {}
    );
    assert.equal(original.value, "2026-12-01T05:05:29.813Z");
  });

  await check("M1326-6 RAW also uses serial for date mappings; injection still blocked in USER_ENTERED", () => {
    const rawCell = applyMappingValueFormat(
      "2026-12-01T05:05:29.813Z",
      {
        valueFormat: "date_only",
        datePattern: "YYYY-MM-DD",
        timezone: "UTC",
      },
      "RAW",
      {}
    );
    assert.equal(typeof rawCell.value, "number");
    assert.equal(rawCell.displayText, "2026-12-01");
    assert.equal(
      toSheetCell("=cmd", { valueInputMode: "USER_ENTERED" }),
      "'=cmd"
    );
  });

  await check("M1326-7 collectDateNumberFormats only for date-mapped columns", () => {
    const mappings = parseColumnMappings([
      { header: "Lead Name", path: "author.name" },
      {
        header: "Post Date",
        path: "publishedAt",
        valueFormat: "date_only",
        datePattern: "DD/MM/YYYY",
      },
      { header: "Post Content", path: "content" },
    ]);
    const formats = collectDateNumberFormats(mappings, [
      "Lead Name",
      "Post Date",
      "Post Content",
    ], 0);
    assert.equal(formats.length, 1);
    assert.equal(formats[0].columnIndex, 1);
    assert.equal(formats[0].pattern, "dd/mm/yyyy");
  });

  await check("M1326-8 strict identity: shuffled / unrelated / missing never index-match", () => {
    const requested = [
      "https://www.linkedin.com/in/alice",
      "https://www.linkedin.com/in/bob",
      "https://www.linkedin.com/in/carol",
    ];
    const shuffled = [
      {
        source: "profile-detail",
        publicIdentifier: "carol",
        url: "https://www.linkedin.com/in/carol",
        headline: "C",
      },
      {
        source: "profile-detail",
        publicIdentifier: "alice",
        url: "https://www.linkedin.com/in/alice",
        headline: "A",
      },
      { error: "not found", message: "missing bob" },
    ];
    assert.equal(pickProfileRow(shuffled, requested[0]).publicIdentifier, "alice");
    assert.equal(pickProfileRow(shuffled, requested[1]), null); // missing/error row
    assert.equal(pickProfileRow(shuffled, requested[2]).publicIdentifier, "carol");
    // Production index helper is a hard no-op
    assert.equal(pickProfileRowAtIndex(shuffled, requested[0], 0), null);
    assert.equal(
      pickProfileRow(
        [{ source: "profile-detail", publicIdentifier: "other", headline: "X" }],
        "https://www.linkedin.com/in/wanted"
      ),
      null
    );
  });

  await check("M1326-9 www normalization still works without weakening identity", () => {
    const row = {
      source: "profile-detail",
      publicIdentifier: "neha-kapoor",
      url: "https://www.linkedin.com/in/neha-kapoor/",
      headline: "VP",
    };
    assert.ok(pickProfileRow([row], "https://linkedin.com/in/neha-kapoor"));
    assert.equal(normKey(row.url).includes("neha-kapoor"), true);
  });

  await check("M1326-10 batch miss marks attempted — no duplicate Actor charge", async () => {
    let actorStarts = 0;
    const jsonRes = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify(body),
      json: async () => body,
    });
    const fetchImpl = async (url, opts) => {
      const method = String(opts?.method || "GET").toUpperCase();
      const u = String(url);
      if (method === "POST" && /\/acts\/[^/]+\/runs(\?|$)/.test(u)) {
        actorStarts += 1;
        return jsonRes(201, {
          data: {
            id: `run-${actorStarts}`,
            status: "SUCCEEDED",
            defaultDatasetId: `ds-${actorStarts}`,
          },
        });
      }
      if (/\/datasets\/[^/]+\/items/.test(u)) {
        return jsonRes(200, {
          data: {
            items: [
              {
                source: "profile-detail",
                publicIdentifier: "someone-else",
                url: "https://www.linkedin.com/in/someone-else",
                headline: "Nope",
              },
            ],
          },
        });
      }
      if (/\/actor-runs\/|\/runs\//.test(u)) {
        return jsonRes(200, {
          data: {
            id: "run-1",
            status: "SUCCEEDED",
            defaultDatasetId: "ds-1",
          },
        });
      }
      return jsonRes(200, {});
    };

    const session = createApifyLookupSession({
      credential: { secret: { apiToken: "tok" }, config: {} },
      workspaceId: "ws",
      allowLive: true,
      fetchImpl,
      remainingChargeUsd: 1,
      cacheTtlMs: 60_000,
    });
    const url = `https://www.linkedin.com/in/budget-safe-${Date.now()}`;
    await session.prefetchProfiles([url]);
    const afterPrefetch = actorStarts;
    assert.ok(afterPrefetch >= 1, "prefetch started Actor");
    const again = await session.getProfile(url);
    assert.equal(again, null);
    assert.equal(
      actorStarts,
      afterPrefetch,
      "getProfile must not start another Actor after batch miss"
    );
  });

  await check("M1326-11 pickCurrentCompany + mapProfile fixture still harvest", () => {
    const cur = pickCurrentCompany({
      currentPosition: [
        {
          title: "VP",
          companyName: "BrightCart",
          companyLinkedinUrl: "https://www.linkedin.com/company/brightcart",
        },
      ],
    });
    assert.equal(cur.companyName, "BrightCart");
    const mapped = mapProfile(
      fixture.apifyProfile,
      "https://www.linkedin.com/in/neha-kapoor"
    );
    assert.equal(mapped.status, "matched");
    assert.equal(mapped.patch["author.location"], "Mumbai, India");
  });

  await check("M1326-12 pattern helpers + valueFormat aliases", () => {
    assert.equal(normalizeValueFormat("date-only"), "date_only");
    assert.equal(patternToSheetsNumberFormat("DD MMM YYYY", false), "dd mmm yyyy");
    assert.equal(patternToSheetsNumberFormat("DD/MM/YYYY", true), "dd/mm/yyyy hh:mm");
  });

  console.log(`\nM13.2.6: ${passed} checks passed`);
  if (!process.exitCode) console.log("M13.2.6 PASS");
  else console.error("M13.2.6 FAIL");
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
