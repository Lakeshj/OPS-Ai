/**
 * M13.2.5A — Read-only inspection of an EXISTING Apify Actor run / dataset.
 * Does NOT start Actors. Does NOT create billable runs.
 *
 * Usage (on a host with Apify credential in DB, or token via env):
 *   APIFY_RUN_ID=xxxxx node scripts/diagnose-apify-enrichment-dataset-m1325a.js
 *   APIFY_DATASET_ID=xxxxx node scripts/diagnose-apify-enrichment-dataset-m1325a.js
 *
 * Optional:
 *   ENRICHMENT_WORKSPACE_ID, ENRICHMENT_APIFY_CREDENTIAL_ID
 *   APIFY_TOKEN (only if credential rows are unavailable — never commit tokens)
 *
 * Prints sanitized field presence only — no emails/phones/full bios.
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
            "Set APIFY_DATASET_INSPECT=1 and APIFY_RUN_ID or APIFY_DATASET_ID to inspect an existing dataset. No Actor will be started.",
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  const runId = String(process.env.APIFY_RUN_ID || "").trim();
  const datasetIdEnv = String(process.env.APIFY_DATASET_ID || "").trim();
  if (!runId && !datasetIdEnv) {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        reason: "Provide APIFY_RUN_ID or APIFY_DATASET_ID for an existing run.",
      })
    );
    process.exit(1);
  }

  const { pool } = require("../config/database");
  const {
    createApifyClient,
    extractToken,
  } = require("../services/dataEnrichment/apifyRunner");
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
  let datasetId = datasetIdEnv;
  let runStatus = null;
  if (runId) {
    const run = await client.getRun(runId);
    const data = run.body?.data || run.body || {};
    runStatus = data.status || null;
    datasetId = data.defaultDatasetId || datasetId;
  }
  if (!datasetId) {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        reason: "Run has no defaultDatasetId.",
        runId,
        runStatus,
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
    const keys = row && typeof row === "object" ? Object.keys(row).slice(0, 25) : [];
    const pub = row?.publicIdentifier || null;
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
      companyName: Boolean(current.companyName),
      companyUrl: Boolean(current.companyUrl),
      source: row?.source || null,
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
    };
  }

  console.log(
    JSON.stringify(
      {
        status: "OK",
        credentialId: credentialId ? String(credentialId).slice(0, 8) : null,
        runId: runId || null,
        runStatus,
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
  process.exit(0);
})().catch((e) => {
  console.error(JSON.stringify({ status: "ERROR", message: e.message || String(e) }));
  process.exit(1);
});
