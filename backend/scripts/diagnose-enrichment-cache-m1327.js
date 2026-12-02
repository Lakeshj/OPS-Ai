/**
 * M13.2.7 — Read-only report of potentially contaminated company cache rows.
 * Does NOT delete or rewrite production cache. Safe to run on prod host.
 *
 * Usage:
 *   WORKSPACE_ID=<uuid> node scripts/diagnose-enrichment-cache-m1327.js
 *   LIST_ALL_WORKSPACES=1 node scripts/diagnose-enrichment-cache-m1327.js
 *
 * Contaminated heuristic (firmographics v1):
 * - kind=company AND fields_key IN ('firmographics','firmographics:v1')
 * - OR payload linkedin/url slug disagrees with identity_key slug
 *
 * Remediation (requires separate approval):
 * - New writes use fields_key=firmographics:v2 (automatic after deploy)
 * - Optional selective DELETE of fields_key='firmographics' rows only
 */
require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const {
  companySlugFromUrl,
  companyIdentitiesMatch,
  COMPANY_FIELDS_KEY,
} = require("../services/dataEnrichment/apifyBatch");

const main = async () => {
  const workspaceId = process.env.WORKSPACE_ID || null;
  const listAll = process.env.LIST_ALL_WORKSPACES === "1";

  console.log("M13.2.7 enrichment cache integrity (READ-ONLY)");
  console.log(`Active company fieldsKey: ${COMPANY_FIELDS_KEY}`);
  console.log(`Workspace filter: ${workspaceId || (listAll ? "ALL" : "(set WORKSPACE_ID)")}`);

  if (!workspaceId && !listAll) {
    console.log(
      JSON.stringify(
        {
          status: "BLOCKED_LOCAL",
          reason:
            "Set WORKSPACE_ID or LIST_ALL_WORKSPACES=1. No production modifications performed.",
          remediation:
            "After deploy, firmographics:v2 isolates new writes. Approve selective DELETE of fields_key='firmographics' rows only.",
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  const db = require("../config/database");
  const pool = db.pool || db;

  const params = [];
  let sql = `
    SELECT id, workspace_id, provider, kind, identity_key, fields_key,
           LEFT(payload_json, 4000) AS payload_json, expires_at, updated_at
    FROM workflow_enrichment_cache
    WHERE kind = 'company' AND provider = 'apify'
  `;
  if (workspaceId) {
    sql += ` AND workspace_id = ?`;
    params.push(workspaceId);
  }
  sql += ` ORDER BY updated_at DESC LIMIT 500`;

  const [rows] = await pool.execute(sql, params);
  const suspect = [];
  const legacy = [];
  const okV2 = [];

  for (const row of rows) {
    let payload = null;
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      payload = null;
    }
    const identityKey = String(row.identity_key || "");
    const fieldsKey = String(row.fields_key || "");
    const entry = {
      id: row.id,
      workspaceId: row.workspace_id,
      identityKey,
      fieldsKey,
      identitySlug: companySlugFromUrl(identityKey) || null,
      payloadSlug: payload
        ? companySlugFromUrl(
            payload.linkedinUrl || payload.url || payload.universalName || ""
          ) || String(payload.universalName || "").toLowerCase() || null
        : null,
      payloadName: payload?.name || null,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
    };

    if (fieldsKey === "firmographics" || fieldsKey === "firmographics:v1") {
      legacy.push(entry);
      if (!payload || !companyIdentitiesMatch(identityKey, payload)) {
        suspect.push({
          ...entry,
          reason: !payload
            ? "unparseable_payload"
            : "identity_mismatch_or_empty_slug_collision",
        });
      }
    } else if (fieldsKey === COMPANY_FIELDS_KEY) {
      if (payload && companyIdentitiesMatch(identityKey, payload)) {
        okV2.push(entry);
      } else {
        suspect.push({
          ...entry,
          reason: "v2_identity_mismatch",
        });
      }
    }
  }

  console.log(
    JSON.stringify(
      {
        status: "OK_READONLY",
        scanned: rows.length,
        legacyFirmographicsCount: legacy.length,
        suspectCount: suspect.length,
        okV2Count: okV2.length,
        suspectSample: suspect.slice(0, 25),
        legacySample: legacy.slice(0, 10),
        note: "No rows deleted. Approve selective invalidation separately.",
      },
      null,
      2
    )
  );
  process.exit(0);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
