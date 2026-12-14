/**
 * Offline smoke for M13.2.14A.5 benchmark tooling (no Apify starts).
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const runner = path.join(__dirname, "benchmark-linkedin-providers-m13214a5.js");
const profileDiag = path.join(
  __dirname,
  "diagnose-profile-enrichment-m13214a5.js"
);
const fixture = path.join(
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

check("runner syntax", () => {
  execFileSync(process.execPath, ["--check", runner], { stdio: "pipe" });
});

check("profile diagnostic syntax", () => {
  execFileSync(process.execPath, ["--check", profileDiag], { stdio: "pipe" });
});

check("dry-run default produces plan under $3 / 8 starts", () => {
  const out = execFileSync(process.execPath, [runner, "--dry-run"], {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, BENCHMARK_LIVE_APPROVED: "", CONFIRM_SPEND_USD: "" },
  });
  const json = JSON.parse(out);
  assert.equal(json.mode, "DRY_RUN");
  assert.ok(json.plan.ok);
  assert.equal(json.plan.jobs.length, 8);
  assert.ok(json.plan.estimatedTotal <= 3);
  assert.equal(json.plan.chargeEnforcement.status, "ENFORCEABLE");
  const labels = json.plan.jobs.map((j) => j.label);
  assert.ok(labels.some((l) => l.startsWith("scrapeforge_individual")));
  assert.ok(labels.some((l) => l.startsWith("cornersight_individual")));
  assert.ok(labels.includes("scrapeforge_grouped_or"));
  assert.ok(labels.includes("cornersight_grouped_or"));
  const sf = json.plan.jobs.find((j) => j.provider === "scrapeforge");
  assert.equal(sf.input.postedLimit, "24h");
  assert.equal(sf.input.maxPosts, 15);
  const cs = json.plan.jobs.find((j) => j.provider === "cornersight");
  assert.equal(cs.input.datePosted, "PAST_24_HOURS");
  assert.equal(cs.input.sort, "DATE_POSTED");
  assert.ok(Array.isArray(cs.input.keywords));
});

check("live without approval stays dry or blocked", () => {
  let out = "";
  let code = 0;
  try {
    out = execFileSync(process.execPath, [runner, "--live"], {
      encoding: "utf8",
      cwd: root,
      env: { ...process.env, BENCHMARK_LIVE_APPROVED: "", CONFIRM_SPEND_USD: "" },
    });
  } catch (err) {
    code = err.status || 1;
    out = err.stdout || "";
  }
  const json = JSON.parse(out);
  assert.equal(json.mode, "DRY_RUN");
  assert.ok(json.blockers.length >= 1);
  assert.ok(code === 0 || code === 2, `unexpected exit ${code}`);
});

check("fixture matches runner limits", () => {
  const cfg = JSON.parse(fs.readFileSync(fixture, "utf8"));
  assert.equal(cfg.execute, false);
  assert.equal(cfg.limits.maxSpendUsd, 3);
  assert.equal(cfg.limits.maxActorStartsTotal, 8);
  assert.ok(cfg.providers[1].actorId);
});

check("profile diag help mentions maxPosts:1", () => {
  const out = execFileSync(process.execPath, [profileDiag], {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, LINKEDIN_PROFILE_DIAG: "" },
  });
  const json = JSON.parse(out);
  assert.equal(json.status, "BLOCKED");
  assert.equal(json.codeEvidence.input.maxPosts, 1);
});

check("apifyBatch still hardcodes maxPosts 1 (no silent fix)", () => {
  const src = fs.readFileSync(
    path.join(root, "services/dataEnrichment/apifyBatch.js"),
    "utf8"
  );
  assert.ok(/maxPosts:\s*1/.test(src));
});

if (!process.exitCode) {
  console.log("M13214A5 benchmark tooling smoke OK");
}
