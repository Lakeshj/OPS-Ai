/**
 * M13.2.5A / M13.2.6 — Read-only inspection of EXISTING Apify enrichment Actor runs.
 * Does NOT start Actors. Does NOT create billable runs.
 *
 * Usage (on a host with Apify credential in DB, or token via env):
 *   APIFY_DATASET_INSPECT=1 APIFY_RUN_ID=<enrichmentActorRunId> node scripts/diagnose-apify-enrichment-dataset-m1325a.js
 *   APIFY_DATASET_INSPECT=1 APIFY_DATASET_ID=<id> node scripts/diagnose-apify-enrichment-dataset-m1325a.js
 *   APIFY_DATASET_INSPECT=1 WORKFLOW_RUN_ID=<opsaiRunId> node scripts/diagnose-apify-enrichment-dataset-m1325a.js
 *   APIFY_DATASET_INSPECT=1 LIST_RECENT_ENRICHMENT_RUNS=1 node scripts/diagnose-apify-enrichment-dataset-m1325a.js
 *
 * Optional:
 *   ENRICHMENT_WORKSPACE_ID, ENRICHMENT_APIFY_CREDENTIAL_ID
 *   APIFY_TOKEN (only if credential rows are unavailable — never commit tokens)
 *   APIFY_PROBE_PROFILE_URL — test identity match / harvest against one URL
 *
 * Prints sanitized field presence only — no emails/phones/full bios.
 *
 * Do not confuse OpsAi workflow run IDs or LinkedIn discovery Actor runs with
 * Data Enrichment profile/company Actor run IDs (see PROFILE_ACTOR / COMPANY_ACTOR).
 */
require("dotenv").config();

const APPROVED = String(process.env.APIFY_DATASET_INSPECT || "") === "1";

(async () => {
  if (!APPROVED) {
    console.log(
      JSON.stringify(
        {
          status: "BLOCKED",
          reason:
            "Set APIFY_DATASET_INSPECT=1 and APIFY_RUN_ID, APIFY_DATASET_ID, WORKFLOW_RUN_ID, or LIST_RECENT_ENRICHMENT_RUNS=1. No Actor will be started.",
          vpsCommands: [
            "cd /path/to/backend && APIFY_DATASET_INSPECT=1 WORKFLOW_RUN_ID=908db099-645b-4846-a545-7fdf4a645aae node scripts/diagnose-apify-enrichment-dataset-m1325a.js",
            "cd /path/to/backend && APIFY_DATASET_INSPECT=1 LIST_RECENT_ENRICHMENT_RUNS=1 node scripts/diagnose-apify-enrichment-dataset-m1325a.js",
            "cd /path/to/backend && APIFY_DATASET_INSPECT=1 APIFY_RUN_ID=<profileOrCompanyActorRunId> APIFY_PROBE_PROFILE_URL='https://www.linkedin.com/in/…' node scripts/diagnose-apify-enrichment-dataset-m1325a.js",
          ],
          enrichmentActors: {
            profile: "kTfhD8wSCMRXlhNmE (scrapeforge/linkedin-all-in-one)",
            company: "Pu0EG3fJcJbulEm7Q (andrew_babo/linkedin-company)",
          },
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  const runId = String(process.env.APIFY_RUN_ID || "").trim();
  const datasetIdEnv = String(process.env.APIFY_DATASET_ID || "").trim();
  const workflowRunId = String(process.env.WORKFLOW_RUN_ID || "").trim();
  const listRecent =
    String(process.env.LIST_RECENT_ENRICHMENT_RUNS || "") === "1";

  const { pool } = require("../config/database");
  const {
    createApifyClient,
    extractToken,
  } = require("../services/dataEnrichment/apifyRunner");
  const { PROFILE_ACTOR, COMPANY_ACTOR } = require("../services/dataEnrichment/apifyActors");
  const { pickProfileRow } = require("../services/dataEnrichment/apifyBatch");
  const {
    mapProfile,
    pickCurrentCompany,
  } = require("../services/dataEnrichment/providers/apify");

  let token = String(process.env.APIFY_TOKEN || "").trim();
  let credentialId = null;
  if (!token) {
    const preferred = process.env.ENRICHMENT_APIFY_CREDENTIAL_ID || null;
    const workspaceId = process.env.ENRICHMENT_WORKSPACE_ID || null;
    let rows = [];
    if (preferred) {
      const [r] = await pool.execute(
        `SELECT id, workspace_id FROM workflow_credentials WHERE id = ? AND type = 'apify' LIMIT 1`,
        [preferred]
      );
      rows = r;
    } else {
      const params = ["apify"];
      let sql = `SELECT id, workspace_id FROM workflow_credentials WHERE type = ?`;
      if (workspaceId) {
        sql += ` AND workspace_id = ?`;
        params.push(workspaceId);
      }
      sql += ` ORDER BY updated_at DESC LIMIT 1`;
      const [r] = await pool.execute(sql, params);
      rows = r;
    }
    if (!rows[0]) {
      console.log(
        JSON.stringify({
          status: "BLOCKED",
          reason:
            "No Apify credential in this database and APIFY_TOKEN not set. Run on production host or supply read-only token.",
        })
      );
      process.exit(1);
    }
    credentialId = rows[0].id;
    const credentials = require("../modules/workflows/credentials.service");
    const cred = await credentials.getForWorkspace(
      rows[0].id,
      rows[0].workspace_id
    );
    token = extractToken(cred);
  }

  if (!token) {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        reason: "Apify token unavailable after credential resolve.",
      })
    );
    process.exit(1);
  }

  const client = createApifyClient({ token, actorId: "diagnose" });

  // --- Resolve Actor run IDs from OpsAi workflow run output / logs ---
  if (workflowRunId && !runId && !datasetIdEnv) {
    try {
      const [rows] = await pool.execute(
        `SELECT id, status, output_json, error, started_at, finished_at
         FROM workflow_runs WHERE id = ? LIMIT 1`,
        [workflowRunId]
      );
      if (!rows[0]) {
        console.log(
          JSON.stringify({
            status: "BLOCKED",
            reason: "WORKFLOW_RUN_ID not found in this database (local ≠ prod).",
            workflowRunId,
            next: "Run on VPS / production DB, or use LIST_RECENT_ENRICHMENT_RUNS=1 / APIFY_RUN_ID.",
          })
        );
        process.exit(1);
      }
      const blob = JSON.stringify(rows[0].output_json || {});
      const actorRunIds = [
        ...new Set(
          [
            ...blob.matchAll(
              /"(?:profileActorRunId|companyActorRunId|actorRunId)"\s*:\s*"([^"]+)"/g
            ),
          ].map((m) => m[1])
        ),
      ];
      const enrichBits = [
        ...blob.matchAll(
          /"(enriched|unmatched|providerRequests|profileActorRuns|companyActorRuns|harvestedCompanyKeys|profileUrls|companyKeys|profileDatasetItemCount|profileMatchedCount)"\s*:\s*([^,}\]]+)/g
        ),
      ].map((m) => `${m[1]}=${m[2]}`);
      console.log(
        JSON.stringify(
          {
            status: actorRunIds.length ? "OK" : "NEED_LIST_RECENT",
            workflowRunId,
            runStatus: rows[0].status,
            started_at: rows[0].started_at,
            finished_at: rows[0].finished_at,
            enrichBits,
            actorRunIdsFromOutput: actorRunIds,
            note:
              actorRunIds.length === 0
                ? "Older runs may not persist Actor run IDs in output_json. Use LIST_RECENT_ENRICHMENT_RUNS=1 around the workflow timestamp, then re-run with APIFY_RUN_ID."
                : "Re-run this script with each APIFY_RUN_ID to inspect datasets.",
          },
          null,
          2
        )
      );
      if (!actorRunIds.length && !listRecent) process.exit(0);
    } catch (e) {
      console.log(
        JSON.stringify({
          status: "BLOCKED",
          reason: e.message,
          workflowRunId,
        })
      );
      process.exit(1);
    }
  }

  if (listRecent) {
    const listActorRuns = async (actorId, label) => {
      const url = `https://api.apify.com/v2/acts/${encodeURIComponent(
        actorId
      )}/runs?limit=15&desc=1`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await res.json().catch(() => ({}));
      const items = body?.data?.items || body?.items || [];
      return {
        label,
        actorId,
        httpStatus: res.status,
        runs: (Array.isArray(items) ? items : []).map((r) => ({
          id: r.id,
          status: r.status,
          startedAt: r.startedAt || r.started_at || null,
          finishedAt: r.finishedAt || r.finished_at || null,
          defaultDatasetId: r.defaultDatasetId || null,
          buildId: r.buildId || null,
        })),
      };
    };
    const profile = await listActorRuns(PROFILE_ACTOR.id, "enrichment_profile");
    const company = await listActorRuns(COMPANY_ACTOR.id, "enrichment_company");
    console.log(
      JSON.stringify(
        {
          status: "OK",
          mode: "LIST_RECENT_ENRICHMENT_RUNS",
          note:
            "These are Data Enrichment Actors only — not LinkedIn Lead Discovery. Pick runs near workflow 908db099… finished time, then inspect with APIFY_RUN_ID.",
          profile,
          company,
        },
        null,
        2
      )
    );
    if (!runId && !datasetIdEnv) {
      try {
        await pool.end();
      } catch {
        /* ignore */
      }
      process.exit(0);
    }
  }

  if (!runId && !datasetIdEnv) {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        reason:
          "Provide APIFY_RUN_ID or APIFY_DATASET_ID for an existing enrichment Actor run.",
      })
    );
    process.exit(1);
  }

  let datasetId = datasetIdEnv;
  let runStatus = null;
  let actorId = null;
  if (runId) {
    const run = await client.getRun(runId);
    const data = run.body?.data || run.body || {};
    runStatus = data.status || null;
    datasetId = data.defaultDatasetId || datasetId;
    actorId = data.actId || data.actorId || null;
  }
  if (!datasetId) {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        reason: "Run has no defaultDatasetId.",
        runId,
        runStatus,
        actorId,
      })
    );
    process.exit(1);
  }

  const page = await client.listDatasetItems(datasetId, { limit: 50, offset: 0 });
  const items = Array.isArray(page.body)
    ? page.body
    : Array.isArray(page.body?.data)
      ? page.body.data
      : Array.isArray(page.body?.items)
        ? page.body.items
        : [];

  const sample = items.slice(0, 5).map((row, i) => {
    const keys = row && typeof row === "object" ? Object.keys(row).slice(0, 30) : [];
    const pub = row?.publicIdentifier || row?.vanityName || null;
    const url = row?.url || row?.linkedinUrl || row?.profileUrl || null;
    const current = pickCurrentCompany(row || {});
    return {
      index: i,
      keys,
      hasPublicIdentifier: Boolean(pub),
      hasUrl: Boolean(url),
      hasHeadline: row?.headline != null || row?.occupation != null,
      hasLocation: row?.location != null || row?.geo != null,
      hasName: Boolean(row?.name || row?.fullName || row?.firstName),
      hasCurrentPosition: Array.isArray(row?.currentPosition)
        ? row.currentPosition.length
        : Array.isArray(row?.currentPositions)
          ? row.currentPositions.length
          : 0,
      hasExperience: Array.isArray(row?.experience)
        ? row.experience.length
        : Array.isArray(row?.experiences)
          ? row.experiences.length
          : 0,
      companyName: Boolean(current.companyName),
      companyUrl: Boolean(current.companyUrl),
      source: row?.source || null,
      error: row?.error || row?.errorMessage || null,
    };
  });

  const probeUrl = String(process.env.APIFY_PROBE_PROFILE_URL || "").trim();
  let matchProbe = null;
  if (probeUrl) {
    const picked = pickProfileRow(items, probeUrl);
    const mapped = picked ? mapProfile(picked, probeUrl) : null;
    matchProbe = {
      probeUrl: probeUrl.slice(0, 60),
      picked: Boolean(picked),
      mapStatus: mapped?.status || null,
      appliedPaths: mapped ? Object.keys(mapped.patch || {}) : [],
      harvestedCompanyUrl: Boolean(pickCurrentCompany(picked || {}).companyUrl),
      harvestedCompanyName: Boolean(pickCurrentCompany(picked || {}).companyName),
    };
  }

  console.log(
    JSON.stringify(
      {
        status: "OK",
        credentialId: credentialId ? String(credentialId).slice(0, 8) : null,
        runId: runId || null,
        runStatus,
        actorId,
        isEnrichmentProfileActor: actorId === PROFILE_ACTOR.id,
        isEnrichmentCompanyActor: actorId === COMPANY_ACTOR.id,
        datasetId: String(datasetId).slice(0, 12) + "…",
        itemCount: items.length,
        sample,
        matchProbe,
        note: "Sanitized. No Actor started. Expand with APIFY_PROBE_PROFILE_URL to test identity match.",
      },
      null,
      2
    )
  );
  try {
    await pool.end();
  } catch {
    /* ignore */
  }
  process.exit(0);
})().catch((e) => {
  console.error(JSON.stringify({ status: "ERROR", message: e.message || String(e) }));
  process.exit(1);
});
