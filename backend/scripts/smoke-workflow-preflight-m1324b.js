/**
 * M13.2.4B — static preflight blocks billable enqueue on known bad Sheets config.
 */
const assert = require("node:assert/strict");
const {
  assertWorkflowPreflight,
  validateGoogleSheetsNode,
} = require("../services/workflowPreflight.service");
const { isNonRetryableJobError } = require("../services/workflowWorker.service");

let passed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
};

console.log("\nM13.2.4B preflight + non-retryable errors");

check("PF-1 missing matchColumn fails preflight", () => {
  assert.throws(
    () =>
      assertWorkflowPreflight({
        nodes: [
          { id: "t", type: "trigger", data: { label: "Start" } },
          {
            id: "s",
            type: "googleSheets",
            data: {
              label: "Sheets",
              operation: "appendOrUpdateRows",
              credentialId: "cred-1",
              spreadsheetId: "ss",
              sheetName: "Tab",
              columnMappings: [
                { header: "LinkedIn Post URL", path: "sourcePostUrl" },
              ],
            },
          },
          { id: "r", type: "result", data: { label: "Result" } },
        ],
        edges: [
          { source: "t", target: "s" },
          { source: "s", target: "r" },
        ],
      }),
    (err) =>
      err &&
      err.code === "WORKFLOW_PREFLIGHT_FAILED" &&
      /Matching Column is required/i.test(String(err.message || ""))
  );
});

check("PF-2 valid matchColumn passes", () => {
  const out = assertWorkflowPreflight({
    nodes: [
      { id: "t", type: "trigger", data: {} },
      {
        id: "s",
        type: "googleSheets",
        data: {
          operation: "appendOrUpdateRows",
          credentialId: "cred-1",
          spreadsheetId: "ss",
          matchColumn: "LinkedIn Post URL",
          columnMappings: [
            { header: "LinkedIn Post URL", path: "sourcePostUrl" },
          ],
        },
      },
    ],
    edges: [{ source: "t", target: "s" }],
  });
  assert.equal(out.ok, true);
});

check("PF-3 appendRows does not require matchColumn", () => {
  const issues = validateGoogleSheetsNode({
    data: {
      operation: "appendRows",
      credentialId: "c",
      spreadsheetId: "ss",
    },
  });
  assert.equal(issues.some((i) => /Matching Column/i.test(i)), false);
});

check("PF-4 matchColumn config error is non-retryable", () => {
  assert.equal(
    isNonRetryableJobError(
      { code: "GOOGLE_SHEETS_MATCH_COLUMN" },
      "matchColumn is required for Append or Update"
    ),
    true
  );
  assert.equal(
    isNonRetryableJobError({ code: "TIMEOUT" }, "network glitch"),
    false
  );
});

check("PF-5 expression spreadsheetId is not treated as blank", () => {
  const issues = validateGoogleSheetsNode({
    data: {
      operation: "appendRows",
      credentialId: "c",
      spreadsheetId: "{{steps.trigger.id}}",
    },
  });
  assert.equal(issues.some((i) => /Spreadsheet is required/i.test(i)), false);
});

check("PF-6 GOOGLE_SHEETS_MATCH_COLUMN error carries non-retryable code", () => {
  assert.equal(
    isNonRetryableJobError(
      { code: "GOOGLE_SHEETS_MATCH_COLUMN" },
      "matchColumn is required for Append or Update"
    ),
    true
  );
});

console.log(`\nM13.2.4B preflight: ${passed} checks passed`);
if (!process.exitCode) console.log("M13.2.4B PREFLIGHT PASS");
else console.error("M13.2.4B PREFLIGHT FAIL");
process.exit(process.exitCode || 0);
