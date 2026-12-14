/**
 * M13.2.14A.5 — Read-only profile enrichment INPUT vs dataset investigation.
 *
 * GET-only. Does NOT start Actors. Does NOT change enrichment behaviour.
 *
 *   LINKEDIN_PROFILE_DIAG=1 LIST_PROFILE_RUNS=1 \
 *     WINDOW_START=2026-12-14T03:00:00.000Z WINDOW_END=2026-12-14T09:00:00.000Z \
 *     node scripts/diagnose-profile-enrichment-m13214a5.js
 *
 *   LINKEDIN_PROFILE_DIAG=1 APIFY_RUN_ID=<profileRunId> \
 *     node scripts/diagnose-profile-enrichment-m13214a5.js
 *
 * Compares requested profileUrls[] to returned dataset identities.
 */

require("dotenv").config();

const APPROVED = String(process.env.LINKEDIN_PROFILE_DIAG || "") === "1";
const ACTOR_ID = "kTfhD8wSCMRXlhNmE";

const publicIdFromUrl = (raw) => {
  const s = String(raw || "").toLowerCase();
  const m = s.match(/\/in\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]).replace(/\/$/, "") : null;
};

const apifyGet = async (token, apiPath, query = {}) => {
  const url = new URL(`https://api.apify.com/v2${apiPath}`);
  for (const [k, v] of Object.entries(query)) {
    if (v == null || v === "") continue;
    url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), {
    method: "GET",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: String(text).slice(0, 200) };
  }
  return { status: res.status, body };
};

const resolveToken = async () => {
  let token = String(process.env.APIFY_TOKEN || "").trim();
  if (token) return token;
  const { pool } = require("../config/database");
  const [rows] = await pool.execute(
    `SELECT id, workspace_id FROM workflow_credentials
     WHERE type = 'apify' ORDER BY updated_at DESC LIMIT 1`
  );
  if (!rows[0]) {
    await pool.end().catch(() => {});
    return null;
  }
  const credentials = require("../modules/workflows/credentials.service");
  const cred = await credentials.getForWorkspace(
    rows[0].id,
    rows[0].workspace_id
  );
  const {
    extractToken,
  } = require("../services/linkedinLeadDiscovery/apify/client");
  token = extractToken(cred);
  await pool.end().catch(() => {});
  return token;
};

const resolveInput = async (token, runId, data) => {
  let input = data?.options?.input || data?.input || null;
  if (input) return input;
  const storeId = data?.defaultKeyValueStoreId;
  if (!storeId) return null;
  const inp = await apifyGet(
    token,
    `/key-value-stores/${storeId}/records/INPUT`
  );
  return inp.status === 200 ? inp.body : null;
};

const inspectRun = async (token, runId) => {
  const detail = await apifyGet(token, `/actor-runs/${runId}`);
  const data = detail.body?.data || detail.body || {};
  const input = await resolveInput(token, runId, data);
  const datasetId = data.defaultDatasetId || null;
  let items = [];
  if (datasetId) {
    const ds = await apifyGet(token, `/datasets/${datasetId}/items`, {
      limit: 50,
      clean: 1,
      format: "json",
    });
    items = Array.isArray(ds.body) ? ds.body : ds.body?.data?.items || [];
  }

  const requested = Array.isArray(input?.profileUrls)
    ? input.profileUrls.map(String)
    : [];
  const requestedIds = requested.map(publicIdFromUrl).filter(Boolean);

  const returnedIdentities = items.map((row, idx) => {
    const url =
      row.url || row.linkedinUrl || row.profileUrl || row.inputUrl || null;
    const pub =
      row.publicIdentifier ||
      row.vanityName ||
      publicIdFromUrl(url) ||
      null;
    const nestedProfiles = Array.isArray(row.profiles)
      ? row.profiles.length
      : Array.isArray(row.results)
        ? row.results.length
        : null;
    return {
      index: idx,
      url,
      publicIdentifier: pub,
      source: row.source || null,
      keys: Object.keys(row || {}).slice(0, 25),
      nestedProfileCount: nestedProfiles,
      matchesRequested: pub ? requestedIds.includes(String(pub).toLowerCase()) : false,
    };
  });

  const matchedIds = new Set(
    returnedIdentities
      .filter((r) => r.matchesRequested)
      .map((r) => String(r.publicIdentifier).toLowerCase())
  );
  const missing = requestedIds.filter((id) => !matchedIds.has(id));

  return {
    apifyRunId: runId,
    status: data.status,
    startedAt: data.startedAt,
    finishedAt: data.finishedAt,
    usageTotalUsd: data.usageTotalUsd ?? null,
    buildNumber: data.buildNumber || null,
    input: input
      ? {
          mode: input.mode,
          profileDepth: input.profileDepth,
          maxPosts: input.maxPosts,
          profileUrlCount: requested.length,
          profileUrlsSample: requested.slice(0, 3),
        }
      : null,
    datasetId,
    datasetItemCount: items.length,
    requestedCount: requested.length,
    matchedRequestedCount: matchedIds.size,
    missingRequestedCount: missing.length,
    missingRequestedIdsSample: missing.slice(0, 10),
    returnedIdentities,
    findings: {
      multiUrlSupportedInSchema: true,
      opsAiSendsMaxPosts1: input?.maxPosts === 1,
      schemaMaxPostsAppliesToProfiles: true,
      hypothesis:
        input?.maxPosts === 1 && requested.length > 1
          ? "FAIL — OpsAi integration: maxPosts:1 with N profileUrls likely caps dataset to 1 profile (schema: maxPosts limits profiles in profile-detail mode)"
          : input?.maxPosts == null
            ? "NOT VERIFIED — maxPosts absent"
            : "See matched vs requested counts",
      nestedResults:
        returnedIdentities.some((r) => r.nestedProfileCount > 1)
          ? "Possible nested multi-profile payload — inspect keys"
          : "No nested multi-profile arrays detected in sample",
      doNotChangeEnrichment: true,
    },
  };
};

(async () => {
  if (!APPROVED) {
    console.log(
      JSON.stringify(
        {
          status: "BLOCKED",
          reason:
            "Set LINKEDIN_PROFILE_DIAG=1 with LIST_PROFILE_RUNS=1 and/or APIFY_RUN_ID",
          codeEvidence: {
            file: "backend/services/dataEnrichment/apifyBatch.js",
            input: {
              mode: "profile-detail",
              profileUrls: "chunk (default 10)",
              profileDepth: "basic|full",
              maxPosts: 1,
            },
            schema:
              "scrapeforge maxPosts = Maximum number of results — posts, reactions, comments or profiles, depending on mode",
            pickProfileRow:
              "Strict identity match; single-item fallback only when exactly one profile-like row",
            incompleteBatch:
              "Marked when itemCount < requestedCount; does not start N paid single-URL fallbacks for missing URLs in batch",
          },
          vpsCommands: [
            "cd /var/www/opsai.socialchamps.com/source/backend",
            "LINKEDIN_PROFILE_DIAG=1 LIST_PROFILE_RUNS=1 WINDOW_START=2026-12-14T03:00:00.000Z WINDOW_END=2026-12-14T09:00:00.000Z node scripts/diagnose-profile-enrichment-m13214a5.js",
            "LINKEDIN_PROFILE_DIAG=1 APIFY_RUN_ID=<id> node scripts/diagnose-profile-enrichment-m13214a5.js",
          ],
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  const listRuns = String(process.env.LIST_PROFILE_RUNS || "") === "1";
  const runId = String(process.env.APIFY_RUN_ID || "").trim();
  const windowStart =
    process.env.WINDOW_START || "2026-12-14T03:00:00.000Z";
  const windowEnd = process.env.WINDOW_END || "2026-12-14T09:00:00.000Z";
  const maxPages = Math.min(Number(process.env.MAX_LIST_PAGES) || 6, 12);

  const token = await resolveToken();
  if (!token) {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        reason: "No Apify token",
      })
    );
    process.exit(1);
  }

  const report = {
    status: "OK",
    mode: [],
    schemaNote:
      "scrapeforge maxPosts description explicitly includes profiles for profile-detail mode",
    opsAiCodePath: {
      maxPostsHardcoded: 1,
      profileUrlParam: "profileUrls (array) — correct parameter name",
      chunkDefault: 10,
    },
    runs: [],
  };

  if (runId) {
    report.mode.push("APIFY_RUN");
    report.runs.push(await inspectRun(token, runId));
  }

  if (listRuns) {
    report.mode.push("LIST_PROFILE_RUNS");
    const startMs = Date.parse(windowStart);
    const endMs = Date.parse(windowEnd);
    let offset = 0;
    const profileRunIds = [];
    for (let page = 0; page < maxPages; page += 1) {
      const listed = await apifyGet(token, `/acts/${ACTOR_ID}/runs`, {
        limit: 50,
        desc: 1,
        offset,
      });
      const items = listed.body?.data?.items || listed.body?.items || [];
      if (!items.length) break;
      let oldest = Infinity;
      for (const r of items) {
        const t = Date.parse(r.startedAt || 0);
        if (t < oldest) oldest = t;
        if (t >= startMs && t <= endMs) profileRunIds.push(r.id);
      }
      if (oldest < startMs) break;
      if (items.length < 50) break;
      offset += 50;
    }

    // Inspect up to 8 runs in window (GET only) — filter to profile-detail after INPUT load.
    let inspected = 0;
    for (const id of profileRunIds) {
      if (inspected >= 8) break;
      const summary = await inspectRun(token, id);
      if (summary.input?.mode !== "profile-detail") continue;
      report.runs.push(summary);
      inspected += 1;
    }
    report.listMeta = {
      windowStart,
      windowEnd,
      candidateRunIdsInWindow: profileRunIds.length,
      profileDetailInspected: inspected,
    };
  }

  const withMaxPosts1 = report.runs.filter((r) => r.input?.maxPosts === 1);
  const multiUrlOneItem = report.runs.filter(
    (r) =>
      (r.input?.profileUrlCount || 0) > 1 && (r.datasetItemCount || 0) <= 1
  );

  report.aggregate = {
    inspected: report.runs.length,
    maxPostsEquals1: withMaxPosts1.length,
    multiUrlWithOneOrFewerItems: multiUrlOneItem.length,
    conclusion:
      multiUrlOneItem.length > 0
        ? "PASS hypothesis — multi-URL profile-detail runs with maxPosts:1 return ≤1 dataset item; OpsAi integration defect likely (do not change behaviour in this milestone)"
        : report.runs.length
          ? "Inspect returned counts — confirm against INPUT"
          : "No profile-detail runs inspected",
  };

  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
})().catch((err) => {
  console.log(
    JSON.stringify({ status: "ERROR", message: err.message }, null, 2)
  );
  process.exit(1);
});
