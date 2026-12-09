/**
 * M13.2.9 — Field survival, YYYY-MM-DD dates, editor_partial enqueue, dirty gate notes.
 * Offline only — no live Actors / Sheets writes.
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.join(__dirname, "..");

const {
  SOCIALCHAMPS_MANDATORY_MAPPINGS,
  LEGACY_COMPAT_PATHS,
} = require("../services/linkedinLeadDiscovery/outputContract");
const {
  formatMappedValue,
  normalizeDatePattern,
} = require("../services/sheetsValueFormat");
const { mergeEnrichment } = require("../services/dataEnrichment/merge");
const engineSrc = require("fs").readFileSync(
  path.join(ROOT, "services/workflowEngine.service.js"),
  "utf8"
);
const serviceSrc = require("fs").readFileSync(
  path.join(ROOT, "modules/workflows/workflows.service.js"),
  "utf8"
);

let passed = 0;
let failed = 0;

const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(err && err.stack ? err.stack : err);
  }
};

(async () => {
  await check("M1329-1 mandatory mappings include four new fields + YYYY-MM-DD", () => {
    const byHeader = Object.fromEntries(
      SOCIALCHAMPS_MANDATORY_MAPPINGS.map((m) => [m.header, m])
    );
    // M13.2.14A: recommended Sr. No. uses tab-local sheetDisplaySerial (registry serialNo preserved).
    assert.equal(byHeader["Sr. No."].path, "sheetDisplaySerial");
    assert.equal(byHeader["Unique ID"].path, "leadId");
    assert.equal(byHeader["Execution Date"].path, "executionDate");
    assert.equal(byHeader["Execution Date"].datePattern, "YYYY-MM-DD");
    assert.equal(byHeader["Phrases"].path, "matchedPhrases");
    assert.equal(byHeader["Post Date"].datePattern, "YYYY-MM-DD");
    assert.equal(byHeader["Post Date"].valueFormat, "date_only");
    for (const p of ["serialNo", "leadId", "executionDate", "matchedPhrases"]) {
      assert.ok(LEGACY_COMPAT_PATHS.includes(p), p);
    }
  });

  await check("M1329-2 date_only defaults to YYYY-MM-DD Asia/Kolkata serial", () => {
    assert.equal(normalizeDatePattern(), "YYYY-MM-DD");
    assert.equal(normalizeDatePattern("DD/MM/YYYY"), "DD/MM/YYYY");
    const exec = formatMappedValue("2026-12-03T18:30:00.000Z", {
      valueFormat: "date_only",
      timezone: "Asia/Kolkata",
      preferSheetsSerial: true,
    });
    assert.equal(exec.displayText, "2026-12-04");
    assert.equal(typeof exec.value, "number");
    const post = formatMappedValue("2026-12-02T14:15:38.569Z", {
      valueFormat: "date_only",
      datePattern: "YYYY-MM-DD",
      timezone: "Asia/Kolkata",
      preferSheetsSerial: true,
    });
    assert.equal(post.displayText, "2026-12-02");
  });

  await check("M1329-3 enrichment merge preserves additive discovery fields", () => {
    const base = {
      leadId: "lead_abc",
      serialNo: 7,
      executionDate: "2026-12-03T04:30:00.000Z",
      matchedPhrases: [{ phrase: "Looking for SEO agency" }],
      author: { company: "Acme", profileUrl: "https://linkedin.com/in/x" },
    };
    const merged = mergeEnrichment(base, {
      "company.website": "https://acme.example",
    });
    assert.equal(merged.item.leadId, "lead_abc");
    assert.equal(merged.item.serialNo, 7);
    assert.equal(merged.item.executionDate, "2026-12-03T04:30:00.000Z");
    assert.equal(merged.item.matchedPhrases[0].phrase, "Looking for SEO agency");
    assert.equal(merged.item.company.website, "https://acme.example");
  });

  await check("M1329-4 editor_partial uses shared worker queue (no second system)", () => {
    assert.ok(engineSrc.includes('source === "editor_partial"'));
    assert.ok(engineSrc.includes("executeEditorPartialRun"));
    assert.ok(serviceSrc.includes("enqueueEditorPartialRun"));
    assert.ok(serviceSrc.includes('source: "editor_partial"'));
    assert.ok(serviceSrc.includes("idempotencyKey"));
    // Default path is async enqueue; sync remains escape hatch only.
    assert.ok(serviceSrc.includes("body?.sync === true"));
  });

  await check("M1329-5 workflow_lead_records migration applied locally", async () => {
    const { pool } = require("../config/database");
    const [tables] = await pool.execute(
      "SHOW TABLES LIKE 'workflow_lead_records'"
    );
    assert.ok(tables.length >= 1, "workflow_lead_records missing — run db:migrate");
    await pool.end?.();
  });

  console.log(`\nM13.2.9 offline: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
