/**
 * M13.2.14A.1 — Read-only recovery diagnostic for Dec 10 Actor / workflow outputs.
 * Does NOT start Actors, write Sheets, or mutate production data.
 *
 * Usage (on host with DB + optional Apify token for metadata only):
 *   node scripts/diagnose-recovery-m13214a1-readonly.js
 *   WORKFLOW_ID=... RUN_IDS=3a7e9994-...,a97a48f0-... node scripts/diagnose-recovery-m13214a1-readonly.js
 *   APIFY_TOKEN=... APIFY_RUN_IDS=comma,separated node scripts/diagnose-recovery-m13214a1-readonly.js
 */
/* eslint-disable no-console */

const KNOWN_RUNS = [
  "3a7e9994-a85e-4ac0-843a-231e51cda02a",
  "a97a48f0-9bb1-4699-8e9b-fc11d9f074f5",
  "1526746a-0293-4d1f-bd25-4693d4e7fdd1",
];

const runIds = String(process.env.RUN_IDS || "")
  .split(/[,\s]+/)
  .map((s) => s.trim())
  .filter(Boolean);
const ids = runIds.length ? runIds : KNOWN_RUNS;

const print = (title, body) => {
  console.log(`\n=== ${title} ===`);
  console.log(body);
};

(async () => {
  print(
    "Purpose",
    "Locate already-paid discovery outputs (workflow steps, lead registry, Apify datasets) without repeating billable search."
  );

  print(
    "SQL — workflow runs + step outputs (MySQL)",
    `-- Replace ? with run ids
SELECT id, workflow_id, status, error, created_at, completed_at
FROM workflow_runs
WHERE id IN (${ids.map(() => "?").join(",")});

SELECT s.run_id, s.node_id, s.node_type, s.status, s.error,
       CHAR_LENGTH(s.output_json) AS output_bytes,
       s.started_at, s.finished_at
FROM workflow_run_steps s
WHERE s.run_id IN (${ids.map(() => "?").join(",")})
ORDER BY s.run_id, s.started_at;

-- Discovery node outputs that may still hold leads
SELECT s.run_id, s.node_id, s.status,
       JSON_LENGTH(JSON_EXTRACT(s.output_json, '$.items')) AS item_count_guess
FROM workflow_run_steps s
WHERE s.run_id IN (${ids.map(() => "?").join(",")})
  AND (s.node_type LIKE '%linkedin%' OR s.node_id LIKE '%linkedin%' OR s.node_id LIKE '%Lead%');`
  );

  print(
    "SQL — lead registry (persistent Unique IDs)",
    `SELECT lead_id, serial_no, source_post_url, review_flag, first_seen_at, last_seen_at
FROM workflow_lead_records
WHERE last_seen_at >= '2026-12-10 00:00:00'
ORDER BY last_seen_at DESC
LIMIT 200;`
  );

  print(
    "SQL — enrichment cache (optional firmographics already paid)",
    `SELECT provider, kind, LEFT(identity_key, 80) AS identity_key, created_at, expires_at
FROM workflow_enrichment_cache
WHERE updated_at >= '2026-12-10 00:00:00'
ORDER BY updated_at DESC
LIMIT 100;`
  );

  print(
    "Apify Console / API (read-only — GET run + dataset, no start)",
    `Extract actor run IDs from PM2 logs (event linkedin_apify_stage_timing).
Then for each runId:
  GET https://api.apify.com/v2/actor-runs/{runId}
  GET https://api.apify.com/v2/datasets/{defaultDatasetId}/items?clean=1&format=json
Do not call POST /acts/.../runs.`
  );

  print(
    "Known Dec 10 workflow run IDs",
    ids.join("\n")
  );

  print(
    "Enrichment nodes from incident",
    "dataEnrichment-1796709019829 (company prefetch failure)\ndataEnrichment-1796709025164 (prior Digital Marketing failure)"
  );

  // Optional live DB probe when pool configured — still read-only.
  if (process.env.PROBE_DB === "1") {
    try {
      const { getPool } = require("../db/pool");
      const db = getPool();
      if (!db) {
        print("DB probe", "No pool — set DB env vars");
        return;
      }
      const [runs] = await db.execute(
        `SELECT id, workflow_id, status, LEFT(COALESCE(error,''), 160) AS error, created_at, completed_at
         FROM workflow_runs WHERE id IN (${ids.map(() => "?").join(",")})`,
        ids
      );
      print("DB probe — runs", JSON.stringify(runs, null, 2));
      const [steps] = await db.execute(
        `SELECT run_id, node_id, node_type, status,
                CHAR_LENGTH(output_json) AS output_bytes,
                CASE WHEN output_json IS NULL THEN 0 ELSE 1 END AS has_output
         FROM workflow_run_steps
         WHERE run_id IN (${ids.map(() => "?").join(",")})
         ORDER BY run_id, started_at`,
        ids
      );
      print("DB probe — steps", JSON.stringify(steps, null, 2));
    } catch (err) {
      print("DB probe error", err.message || String(err));
    }
  } else {
    print(
      "DB probe",
      "Skipped (set PROBE_DB=1 on the app host for read-only SELECT). No writes performed."
    );
  }
})();
