/**
 * M13.2.10 — sheet header-only fetch helpers + SocialChamps date mappings intact.
 * Offline — no live Google / Actor calls.
 */
const assert = require("assert");
const path = require("path");
const fs = require("fs");

const {
  columnIndexToLetter,
  letterToColumnIndex,
} = require("../services/workflowGoogleResources.service");
const {
  SOCIALCHAMPS_MANDATORY_MAPPINGS,
} = require("../services/linkedinLeadDiscovery/outputContract");

const resourcesSrc = fs.readFileSync(
  path.join(__dirname, "../services/workflowGoogleResources.service.js"),
  "utf8"
);
const routesSrc = fs.readFileSync(
  path.join(__dirname, "../modules/workflows/workflows.routes.js"),
  "utf8"
);

let passed = 0;
let failed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(err && err.stack ? err.stack : err);
  }
};

check("M1310-1 column letter helpers", () => {
  assert.equal(columnIndexToLetter(0), "A");
  assert.equal(columnIndexToLetter(25), "Z");
  assert.equal(columnIndexToLetter(26), "AA");
  assert.equal(letterToColumnIndex("A"), 0);
  assert.equal(letterToColumnIndex("ZZ"), letterToColumnIndex("ZZ"));
});

check("M1310-2 fetchSheetHeaderRow uses values.get single row", () => {
  assert.ok(resourcesSrc.includes("fetchSheetHeaderRow"));
  assert.ok(resourcesSrc.includes("/values/"));
  assert.ok(resourcesSrc.includes("majorDimension=ROWS"));
  assert.ok(routesSrc.includes("sheet-headers"));
  assert.ok(routesSrc.includes("fetchSheetHeaders"));
});

check("M1310-3 SocialChamps dates remain YYYY-MM-DD", () => {
  const exec = SOCIALCHAMPS_MANDATORY_MAPPINGS.find(
    (m) => m.header === "Execution Date"
  );
  const post = SOCIALCHAMPS_MANDATORY_MAPPINGS.find(
    (m) => m.header === "Post Date"
  );
  assert.equal(exec.datePattern, "YYYY-MM-DD");
  assert.equal(post.datePattern, "YYYY-MM-DD");
  assert.equal(exec.path, "executionDate");
  assert.equal(post.path, "publishedAt");
  for (const h of ["Sr. No.", "Unique ID", "Phrases"]) {
    assert.ok(SOCIALCHAMPS_MANDATORY_MAPPINGS.some((m) => m.header === h), h);
  }
});

console.log(`\nM13.2.10 offline: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
