/**
 * Offline smoke for M13.2.14A.4.2 diagnostic tooling (no DB, no Apify).
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const diag = path.join(__dirname, "diagnose-linkedin-discovery-m13214a41.js");
const bench = path.join(
  __dirname,
  "fixtures",
  "m13214a42-provider-benchmark.json"
);

const check = (name, fn) => {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
};

check("diagnostic script syntax", () => {
  execFileSync(process.execPath, ["--check", diag], { stdio: "pipe" });
});

check("help mode exits 0 without LINKEDIN_DISCOVERY_DIAG", () => {
  const out = execFileSync(process.execPath, [diag], {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, LINKEDIN_DISCOVERY_DIAG: "" },
  });
  const json = JSON.parse(out);
  assert.equal(json.status, "BLOCKED");
  assert.ok(Array.isArray(json.vpsCommands));
  assert.equal(json.confirmedEvidence.apifyRunId, "UsBSj2hRcV6jwQrN5");
});

check("benchmark fixture valid", () => {
  const cfg = JSON.parse(fs.readFileSync(bench, "utf8"));
  assert.equal(cfg.execute, false);
  assert.equal(cfg.limits.maxSpendUsd, 3);
  assert.equal(cfg.limits.maxActorStartsTotal, 8);
  assert.equal(cfg.limits.maxPostsPerSearch, 15);
  assert.equal(cfg.keywords.length, 3);
  assert.equal(cfg.exclusions.dataEnrichment, false);
  assert.equal(cfg.historicalBaseline.apifyRunId, "UsBSj2hRcV6jwQrN5");
  assert.ok(cfg.keywords.includes("Agency on board"));
});

check("diagnostic source contains two-phase FIND_RUNS + pagination", () => {
  const src = fs.readFileSync(diag, "utf8");
  assert.ok(src.includes("listActorRunsPaginated"));
  assert.ok(src.includes("guessItemCount"));
  assert.ok(src.includes("resolveDeployedCommit"));
  assert.ok(src.includes("INSPECT_KNOWN_RUNS"));
  assert.ok(src.includes("enrichment_profile"));
  assert.ok(!src.includes("ORDER BY COALESCE(finished_at, started_at)"));
  assert.ok(src.includes("ORDER BY started_at"));
});

if (!process.exitCode) {
  console.log("M13214A42 diagnostic tooling smoke OK");
}
