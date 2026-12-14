/**
 * M13.2.14A.4.1 / A.4.2 — Read-only production diagnostic for LinkedIn Lead Discovery.
 *
 * Does NOT start Actors. Does NOT write Sheets. Does NOT mutate workflows.
 * Uses MySQL SELECTs + Apify GET-only endpoints.
 *
 * Never prints API tokens, credential secrets, emails, or phone numbers.
 *
 * Usage (on production VPS, from deployed backend):
 *
 *   cd /var/www/opsai.socialchamps.com/source/backend
 *
 *   LINKEDIN_DISCOVERY_DIAG=1 FIND_RUNS=1 node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 *   LINKEDIN_DISCOVERY_DIAG=1 WORKFLOW_RUN_ID=<uuid> node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 *   LINKEDIN_DISCOVERY_DIAG=1 LIST_ACTOR_RUNS=1 \
 *     WINDOW_START=2026-12-14T03:00:00.000Z WINDOW_END=2026-12-14T09:00:00.000Z \
 *     node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 *   LINKEDIN_DISCOVERY_DIAG=1 SCAN_NOISE=1 \
 *     WINDOW_START=2026-12-14T03:00:00.000Z WINDOW_END=2026-12-14T09:00:00.000Z \
 *     node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 *   LINKEDIN_DISCOVERY_DIAG=1 APIFY_RUN_ID=UsBSj2hRcV6jwQrN5 node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 *   LINKEDIN_DISCOVERY_DIAG=1 INSPECT_KNOWN_RUNS=1 node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 * Optional: WORKSPACE_ID, APIFY_TOKEN, MODE_FILTER=discovery|enrichment|all,
 *           MAX_LIST_PAGES (default 8), PAGE_LIMIT (default 50), MAX_DATASET_ITEMS.
 */

require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");

const APPROVED = String(process.env.LINKEDIN_DISCOVERY_DIAG || "") === "1";
const ACTOR_ID = "kTfhD8wSCMRXlhNmE";
const ACTOR_NAME = "scrapeforge~linkedin-all-in-one";

const SHEET14_TS =
  process.env.SHEET14_TS || "2026-12-14T05:41:30.730Z";
const SHEET15_TS =
  process.env.SHEET15_TS || "2026-12-14T06:22:16.760Z";
const FAILED_RUN =
  process.env.KNOWN_FAILED_RUN || "8445e85a-94ba-4e08-9b93-caee5833183c";

/** Confirmed / historical Actor runs — do not auto-attribute older IDs to Sheet14/15. */
const KNOWN_ACTOR_RUNS = [
  {
    id: "UsBSj2hRcV6jwQrN5",
    note: "Confirmed Dec14 discovery — Agency on board OR Marketing partner required; dataset L3AyaNdtxPyLVf7Wx",
    sheetAttribution: "candidate_sheet_window",
  },
  {
    id: "kwXynrBvpu8JA8ocX",
    note: "Earlier production log — do not auto-attribute to Sheet14/15",
    sheetAttribution: "historical_only",
  },
  {
    id: "FqyiU9Sb26gElfvU6",
    note: "Earlier production log — do not auto-attribute to Sheet14/15",
    sheetAttribution: "historical_only",
  },
  {
    id: "yeRbSYE2upZ1LDUwR",
    note: "Earlier production log — do not auto-attribute to Sheet14/15",
    sheetAttribution: "historical_only",
  },
];

const NOISE_NEEDLES = [
  "european medicines agency",
  "european space agency",
  "food standards agency",
  "pompano beach",
];

const redactText = (value, max = 220) => {
  let s = String(value || "")
    .replace(/[\uD800-\uDFFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  s = s
    .replace(
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
      "[redacted-email]"
    )
    .replace(/\+?\d[\d\s().-]{8,}\d/g, "[redacted-phone]");
  if (s.length > max) s = `${s.slice(0, max)}…`;
  return s;
};

const parseJson = (raw) => {
  if (raw == null) return null;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
};

const resolveDeployedCommit = () => {
  const candidates = [
    process.env.OPSAI_SOURCE_ROOT,
    process.env.GIT_DIR && path.dirname(process.env.GIT_DIR),
    path.resolve(__dirname, "../.."), // …/source when script lives in source/backend/scripts
    path.resolve(__dirname, "../../.."),
    "/var/www/opsai.socialchamps.com/gitsource/ops-ai",
    "/var/www/opsai.socialchamps.com/gitsource",
    "/var/www/opsai.socialchamps.com/source",
    process.cwd(),
    path.resolve(process.cwd(), ".."),
    path.resolve(process.cwd(), "../.."),
  ].filter(Boolean);

  const tried = [];
  for (const dir of candidates) {
    const abs = path.resolve(dir);
    if (tried.includes(abs)) continue;
    tried.push(abs);
    const gitDir = path.join(abs, ".git");
    if (!fs.existsSync(gitDir)) continue;
    try {
      const commit = String(
        execSync("git rev-parse HEAD", {
          cwd: abs,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        })
      ).trim();
      const short = String(
        execSync("git log -1 --oneline", {
          cwd: abs,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        })
      ).trim();
      return {
        status: "OK",
        commit,
        short,
        cwd: abs,
        tried,
      };
    } catch (err) {
      tried.push(`fail:${abs}:${err?.message || "git_error"}`);
    }
  }
  return {
    status: "NOT_VERIFIED",
    commit: null,
    short: null,
    cwd: null,
    tried,
    reason:
      "No readable .git found. Run from /var/www/opsai.socialchamps.com/source/backend or set OPSAI_SOURCE_ROOT.",
  };
};

const printHelp = () => {
  console.log(
    JSON.stringify(
      {
        status: "BLOCKED",
        reason:
          "Set LINKEDIN_DISCOVERY_DIAG=1 plus FIND_RUNS, WORKFLOW_RUN_ID, LIST_ACTOR_RUNS, APIFY_RUN_ID, SCAN_NOISE, and/or INSPECT_KNOWN_RUNS.",
        actor: { id: ACTOR_ID, name: ACTOR_NAME },
        confirmedEvidence: {
          apifyRunId: "UsBSj2hRcV6jwQrN5",
          datasetId: "L3AyaNdtxPyLVf7Wx",
          search: `"Agency on board" OR "Marketing partner required"`,
          noiseInProviderDataset: true,
        },
        sheetAnchors: {
          sheet14: SHEET14_TS,
          sheet15: SHEET15_TS,
          knownFailedRun: FAILED_RUN,
        },
        vpsCommands: [
          "cd /var/www/opsai.socialchamps.com/source/backend",
          "LINKEDIN_DISCOVERY_DIAG=1 FIND_RUNS=1 node scripts/diagnose-linkedin-discovery-m13214a41.js",
          "LINKEDIN_DISCOVERY_DIAG=1 WORKFLOW_RUN_ID=<uuid> node scripts/diagnose-linkedin-discovery-m13214a41.js",
          "LINKEDIN_DISCOVERY_DIAG=1 LIST_ACTOR_RUNS=1 WINDOW_START=2026-12-14T03:00:00.000Z WINDOW_END=2026-12-14T09:00:00.000Z MODE_FILTER=all node scripts/diagnose-linkedin-discovery-m13214a41.js",
          "LINKEDIN_DISCOVERY_DIAG=1 INSPECT_KNOWN_RUNS=1 node scripts/diagnose-linkedin-discovery-m13214a41.js",
          "LINKEDIN_DISCOVERY_DIAG=1 APIFY_RUN_ID=UsBSj2hRcV6jwQrN5 node scripts/diagnose-linkedin-discovery-m13214a41.js",
        ],
      },
      null,
      2
    )
  );
};

const resolveApifyToken = async (pool) => {
  let token = String(process.env.APIFY_TOKEN || "").trim();
  let credentialId = null;
  let workspaceId = process.env.WORKSPACE_ID || null;
  if (token) return { token, credentialId, workspaceId, source: "env" };

  const preferred = process.env.APIFY_CREDENTIAL_ID || null;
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
    return { token: null, credentialId: null, workspaceId, source: null };
  }
  credentialId = rows[0].id;
  workspaceId = rows[0].workspace_id;
  const credentials = require("../modules/workflows/credentials.service");
  const cred = await credentials.getForWorkspace(credentialId, workspaceId);
  const {
    extractToken,
  } = require("../services/linkedinLeadDiscovery/apify/client");
  token = extractToken(cred);
  return { token, credentialId, workspaceId, source: "credential" };
};

const apifyGet = async (token, pathName, query = {}) => {
  const url = new URL(`https://api.apify.com/v2${pathName}`);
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

const summarizeItems = (items) => {
  const list = Array.isArray(items) ? items : [];
  const withPhrase = list.filter((it) => {
    const j = it?.json || it || {};
    return Array.isArray(j.matchedPhrases) && j.matchedPhrases.length > 0;
  }).length;
  const qualified = list.filter((it) => (it?.json || it)?.qualifiedLead === true)
    .length;
  const sampleNoise = [];
  for (const it of list) {
    const j = it?.json || it || {};
    const content = String(j.content || j.text || "");
    const lower = content.toLowerCase();
    const hit = NOISE_NEEDLES.find((n) => lower.includes(n));
    if (hit) {
      sampleNoise.push({
        needle: hit,
        leadId: j.leadId || j.id || null,
        url: j.sourcePostUrl || j.url || null,
        matchedPhrases: j.matchedPhrases || [],
        qualifiedLead: j.qualifiedLead === true,
        classification:
          j._relevance?.classification || j.relevanceStatus || null,
        contentPreview: redactText(content, 160),
      });
    }
  }
  return {
    itemCount: list.length,
    qualifiedLeadTrue: qualified,
    withMatchedPhrases: withPhrase,
    emptyMatchedPhrases: list.length - withPhrase,
    noiseHitsInPersistedOutput: sampleNoise.slice(0, 20),
  };
};

const extractDiscoveryMeta = (stepRow) => {
  const out = parseJson(stepRow.output_json) || {};
  const input = parseJson(stepRow.input_json) || {};
  const items = Array.isArray(out.items)
    ? out.items
    : Array.isArray(out?.output?.items)
      ? out.output.items
      : [];
  const providerMeta =
    out.providerMeta ||
    out?.output?.providerMeta ||
    out?.json?.providerMeta ||
    {};
  const executedConfig =
    out.executedConfig ||
    out?.output?.executedConfig ||
    providerMeta.executedConfig ||
    {};
  return {
    nodeId: stepRow.node_id,
    nodeType: stepRow.node_type,
    status: stepRow.status,
    started_at: stepRow.started_at,
    finished_at: stepRow.finished_at,
    error: stepRow.error ? String(stepRow.error).slice(0, 240) : null,
    qualificationMode:
      executedConfig.qualificationModeResolved ||
      executedConfig.qualificationMode ||
      out.qualificationMode ||
      providerMeta.qualificationMode ||
      null,
    searchStrategy:
      executedConfig.searchStrategy || providerMeta.searchStrategy || null,
    selectedQueries: executedConfig.selectedQueries || null,
    plannedActorSearches:
      providerMeta?.estimatedSearchCoverage?.actorSearches || null,
    selectedKeywords: providerMeta.selectedKeywords || null,
    actorRequestsStarted: providerMeta.actorRequestsStarted ?? null,
    configuredMaxActorRequests:
      providerMeta.configuredMaxActorRequests ?? null,
    rawPostsRetrieved: providerMeta.rawPostsRetrieved ?? null,
    stopReason: providerMeta.stopReason || null,
    usageSnapshot: providerMeta.usageSnapshot
      ? {
          freePlan: providerMeta.usageSnapshot.freePlan ?? null,
          freeRemainingUsd:
            providerMeta.usageSnapshot.freeRemainingUsd ?? null,
          paidRemainingUsd:
            providerMeta.usageSnapshot.paidRemainingUsd ?? null,
        }
      : null,
    excludedByKeyword: out.excludedByKeyword ?? providerMeta.excludedByKeyword,
    itemSummary: summarizeItems(items),
  };
};

const isDiscoveryStep = (s) =>
  /linkedin/i.test(String(s.node_type || "")) ||
  /^linkedinLead/i.test(String(s.node_id || ""));

const isSheetsStep = (s) =>
  /googleSheets|google.?sheets/i.test(String(s.node_type || "")) ||
  /^googleSheets/i.test(String(s.node_id || ""));

const isEnrichmentStep = (s) =>
  /enrich/i.test(String(s.node_type || "")) ||
  /^dataEnrichment/i.test(String(s.node_id || ""));

/** Resolve Actor INPUT via run detail or KV store INPUT record (GET only). */
const resolveRunInput = async (token, runId, data) => {
  let resolved =
    data?.options?.input || data?.input || data?.data?.input || null;
  if (resolved) return resolved;
  const storeId = data?.defaultKeyValueStoreId || null;
  if (!storeId) return null;
  const inp = await apifyGet(
    token,
    `/key-value-stores/${storeId}/records/INPUT`
  );
  if (inp.status === 200) return inp.body;
  return null;
};

const classifyActorMode = (input) => {
  const mode = String(input?.mode || "").trim().toLowerCase();
  if (mode === "post-search") return "discovery";
  if (mode === "profile-detail") return "enrichment_profile";
  if (mode === "post-detail") return "discovery_post_detail";
  if (mode === "company-posts") return "other";
  if (!mode) return "unknown";
  return `other:${mode}`;
};

const summarizeRun = async (
  token,
  r,
  { scanNoise = false, maxDatasetItems = 200 } = {}
) => {
  const detail = await apifyGet(token, `/actor-runs/${r.id}`);
  const data = detail.body?.data || detail.body || {};
  const resolvedInput = await resolveRunInput(token, r.id, data);
  const usage = data.usageTotalUsd ?? data.stats?.costUsd ?? null;
  const datasetId = data.defaultDatasetId || r.defaultDatasetId || null;
  const profileUrlCount = Array.isArray(resolvedInput?.profileUrls)
    ? resolvedInput.profileUrls.length
    : resolvedInput?.profileUrl
      ? 1
      : 0;
  let itemCount = null;
  let noiseHits = [];
  if (scanNoise && datasetId && classifyActorMode(resolvedInput) === "discovery") {
    const ds = await apifyGet(token, `/datasets/${datasetId}/items`, {
      limit: maxDatasetItems,
      clean: 1,
      format: "json",
    });
    const rows = Array.isArray(ds.body)
      ? ds.body
      : ds.body?.data?.items || [];
    itemCount = rows.length;
    for (const row of rows) {
      const blob = `${row.text || ""} ${row.content || ""} ${
        row.commentary || ""
      } ${row.postContent || ""} ${JSON.stringify(row.author || {})}`.toLowerCase();
      for (const needle of NOISE_NEEDLES) {
        if (blob.includes(needle)) {
          noiseHits.push({
            needle,
            url:
              row.url ||
              row.postUrl ||
              row.linkedinUrl ||
              row.link ||
              null,
            preview: redactText(
              row.text || row.content || row.postContent || "",
              140
            ),
          });
        }
      }
    }
  }
  return {
    apifyRunId: r.id,
    status: r.status || data.status,
    startedAt: r.startedAt || data.startedAt,
    finishedAt: r.finishedAt || data.finishedAt,
    buildId: r.buildId || data.buildId || null,
    buildNumber: data.buildNumber || null,
    defaultDatasetId: datasetId,
    usageTotalUsd: usage,
    modeClass: classifyActorMode(resolvedInput),
    input: resolvedInput
      ? {
          mode: resolvedInput.mode || null,
          search: resolvedInput.search || null,
          postedLimit: resolvedInput.postedLimit || null,
          sortBy: resolvedInput.sortBy || null,
          maxPosts: resolvedInput.maxPosts || null,
          profileDepth: resolvedInput.profileDepth || null,
          profileUrlCount,
          contentType: resolvedInput.contentType || null,
        }
      : null,
    datasetItemSampleCount: itemCount,
    noiseHits: noiseHits.slice(0, 30),
    noiseHitCount: noiseHits.length,
  };
};

/**
 * Paginate Actor runs (GET) until window lower bound or page cap.
 * Stops early when oldest listed startedAt is before windowStart.
 */
const listActorRunsPaginated = async (
  token,
  { windowStart, windowEnd, pageLimit = 50, maxPages = 8 }
) => {
  const startMs = Date.parse(windowStart);
  const endMs = Date.parse(windowEnd);
  const collected = [];
  let offset = 0;
  let pages = 0;
  let lastHttp = null;
  let stoppedReason = "max_pages";

  while (pages < maxPages) {
    const listed = await apifyGet(token, `/acts/${ACTOR_ID}/runs`, {
      limit: pageLimit,
      desc: 1,
      offset,
    });
    lastHttp = listed.status;
    const items = listed.body?.data?.items || listed.body?.items || [];
    pages += 1;
    if (!Array.isArray(items) || !items.length) {
      stoppedReason = "empty_page";
      break;
    }
    let oldestOnPage = Infinity;
    for (const r of items) {
      const t = Date.parse(r.startedAt || r.finishedAt || 0);
      if (Number.isFinite(t) && t < oldestOnPage) oldestOnPage = t;
      if (Number.isFinite(t) && t >= startMs && t <= endMs) {
        collected.push(r);
      }
    }
    if (Number.isFinite(oldestOnPage) && oldestOnPage < startMs) {
      stoppedReason = "passed_window_start";
      break;
    }
    if (items.length < pageLimit) {
      stoppedReason = "last_page";
      break;
    }
    offset += pageLimit;
  }

  return {
    httpStatus: lastHttp,
    pagesFetched: pages,
    pageLimit,
    offsetReached: offset,
    stoppedReason,
    windowStart,
    windowEnd,
    inWindowCount: collected.length,
    runs: collected,
  };
};

const guessItemCount = async (pool, stepId) => {
  // PK lookup only — avoids sorting large JSON result sets.
  const [rows] = await pool.execute(
    `SELECT
       CASE
         WHEN output_json IS NULL THEN 0
         WHEN JSON_TYPE(JSON_EXTRACT(output_json, '$.items')) = 'ARRAY'
           THEN JSON_LENGTH(JSON_EXTRACT(output_json, '$.items'))
         WHEN JSON_TYPE(JSON_EXTRACT(output_json, '$.output.items')) = 'ARRAY'
           THEN JSON_LENGTH(JSON_EXTRACT(output_json, '$.output.items'))
         ELSE NULL
       END AS item_count_guess
     FROM workflow_run_steps
     WHERE id = ?
     LIMIT 1`,
    [stepId]
  );
  return rows[0]?.item_count_guess ?? null;
};

(async () => {
  if (!APPROVED) {
    printHelp();
    process.exit(0);
  }

  const findRuns = String(process.env.FIND_RUNS || "") === "1";
  const listActorRuns = String(process.env.LIST_ACTOR_RUNS || "") === "1";
  const scanNoise = String(process.env.SCAN_NOISE || "") === "1";
  const inspectKnown = String(process.env.INSPECT_KNOWN_RUNS || "") === "1";
  const workflowRunId = String(process.env.WORKFLOW_RUN_ID || "").trim();
  const apifyRunId = String(process.env.APIFY_RUN_ID || "").trim();
  // Broader default around Sheet14/15 (A4.2).
  const windowStart =
    process.env.WINDOW_START || "2026-12-14T03:00:00.000Z";
  const windowEnd = process.env.WINDOW_END || "2026-12-14T09:00:00.000Z";
  const modeFilter = String(process.env.MODE_FILTER || "all")
    .trim()
    .toLowerCase();
  const maxDatasetItems = Math.min(
    Math.max(Number(process.env.MAX_DATASET_ITEMS) || 200, 1),
    500
  );
  const pageLimit = Math.min(
    Math.max(Number(process.env.PAGE_LIMIT) || 50, 10),
    100
  );
  const maxListPages = Math.min(
    Math.max(Number(process.env.MAX_LIST_PAGES) || 8, 1),
    20
  );
  const dbWindowStart = process.env.DB_WINDOW_START || "2026-12-14 03:00:00";
  const dbWindowEnd = process.env.DB_WINDOW_END || "2026-12-14 09:00:00";

  if (
    !findRuns &&
    !listActorRuns &&
    !scanNoise &&
    !inspectKnown &&
    !workflowRunId &&
    !apifyRunId
  ) {
    printHelp();
    process.exit(0);
  }

  const { pool } = require("../config/database");
  const report = {
    status: "OK",
    mode: [],
    deployedCommit: resolveDeployedCommit(),
    sheetAnchors: {
      sheet14: SHEET14_TS,
      sheet15: SHEET15_TS,
      failedRun: FAILED_RUN,
    },
    confirmedProviderNoise: {
      apifyRunId: "UsBSj2hRcV6jwQrN5",
      datasetId: "L3AyaNdtxPyLVf7Wx",
      build: "1.0.33",
      search: `"Agency on board" OR "Marketing partner required"`,
      postedLimit: "24h",
      sortBy: "date",
      maxPosts: 34,
      datasetSampleCount: 10,
      usageTotalUsd: 0.01005,
      unrelatedConfirmed: 5,
      examples: [
        "European Medicines Agency (×2)",
        "Pompano Beach property (×2)",
        "Food Standards Agency Board visit (×1)",
      ],
      conclusion:
        "Irrelevant records present in provider dataset for this INPUT — not created by OpsAi normalization. Exact OR vs loose-phrase cause NOT VERIFIED without controlled comparison.",
    },
  };

  if (findRuns) {
    report.mode.push("FIND_RUNS");
    // Phase 1: lightweight run IDs only — no JSON, no COALESCE in ORDER BY.
    const [runs] = await pool.execute(
      `SELECT id, workflow_id, status, started_at, finished_at,
              LEFT(COALESCE(error, ''), 160) AS error_preview
       FROM workflow_runs
       WHERE id = ?
          OR (started_at >= ? AND started_at < ?)
          OR (finished_at >= ? AND finished_at < ?)
       ORDER BY started_at
       LIMIT 80`,
      [
        FAILED_RUN,
        dbWindowStart,
        dbWindowEnd,
        dbWindowStart,
        dbWindowEnd,
      ]
    );

    const enriched = [];
    for (const run of runs) {
      // Phase 2a: step metadata without reading / sorting output_json.
      const [steps] = await pool.execute(
        `SELECT id, node_id, node_type, status, started_at, finished_at,
                LEFT(COALESCE(error, ''), 180) AS error_preview
         FROM workflow_run_steps
         WHERE run_id = ?
           AND (
             node_id LIKE 'linkedinLead%'
             OR node_id LIKE 'googleSheets%'
             OR node_id LIKE 'dataEnrichment%'
             OR node_type LIKE '%linkedin%'
             OR node_type LIKE '%googleSheets%'
             OR node_type LIKE '%google_sheets%'
             OR node_type LIKE '%enrich%'
           )
         ORDER BY started_at
         LIMIT 40`,
        [run.id]
      );

      const discovery = [];
      const sheets = [];
      const enrichment = [];
      for (const s of steps) {
        let item_count_guess = null;
        if (isDiscoveryStep(s)) {
          try {
            item_count_guess = await guessItemCount(pool, s.id);
          } catch (err) {
            item_count_guess = `error:${err.message}`;
          }
          discovery.push({
            node_id: s.node_id,
            status: s.status,
            started_at: s.started_at,
            finished_at: s.finished_at,
            item_count_guess,
            error_preview: s.error_preview || null,
          });
        } else if (isSheetsStep(s)) {
          sheets.push({
            node_id: s.node_id,
            status: s.status,
            started_at: s.started_at,
            finished_at: s.finished_at,
            error_preview: s.error_preview || null,
          });
        } else if (isEnrichmentStep(s)) {
          enrichment.push({
            node_id: s.node_id,
            status: s.status,
            started_at: s.started_at,
            finished_at: s.finished_at,
            error_preview: s.error_preview || null,
          });
        }
      }

      const anchor = new Date(run.finished_at || run.started_at).getTime();
      const ms14 = Math.abs(anchor - Date.parse(SHEET14_TS));
      const ms15 = Math.abs(anchor - Date.parse(SHEET15_TS));
      enriched.push({
        runId: run.id,
        workflowId: run.workflow_id,
        status: run.status,
        started_at: run.started_at,
        finished_at: run.finished_at,
        error_preview: run.error_preview || null,
        isKnownFailedRun: run.id === FAILED_RUN,
        proximityMsToSheet14: Number.isFinite(ms14) ? ms14 : null,
        proximityMsToSheet15: Number.isFinite(ms15) ? ms15 : null,
        discoverySteps: discovery,
        sheetsSteps: sheets,
        enrichmentSteps: enrichment,
        candidateForSheet14:
          discovery.some((d) => Number(d.item_count_guess) === 65) ||
          (ms14 < 45 * 60 * 1000 &&
            discovery.some((d) => Number(d.item_count_guess) >= 60)),
        candidateForSheet15:
          discovery.some((d) => Number(d.item_count_guess) === 52) ||
          (ms15 < 45 * 60 * 1000 &&
            discovery.some(
              (d) =>
                Number(d.item_count_guess) >= 45 &&
                Number(d.item_count_guess) <= 60
            )),
      });
    }

    report.findRuns = {
      window: `${dbWindowStart} → ${dbWindowEnd}`,
      sqlNote:
        "Two-phase: lightweight workflow_runs + step metadata without JSON; item_count via PK JSON_LENGTH only for discovery steps.",
      count: enriched.length,
      runs: enriched,
      procedure: [
        "Prefer discovery item_count_guess 65 near Sheet14 / 52 near Sheet15",
        "Do not assume FAILED_RUN 8445e85a… owns both later sheet exports",
        "Re-run with WORKFLOW_RUN_ID=<chosen>",
      ],
    };
  }

  if (workflowRunId) {
    report.mode.push("WORKFLOW_RUN");
    const [runs] = await pool.execute(
      `SELECT id, workflow_id, status, started_at, finished_at,
              LEFT(COALESCE(error, ''), 200) AS error_preview
       FROM workflow_runs WHERE id = ? LIMIT 1`,
      [workflowRunId]
    );
    if (!runs[0]) {
      report.workflowRun = {
        status: "NOT_FOUND",
        workflowRunId,
        note: "This database has no such run (local ≠ prod).",
      };
    } else {
      const [steps] = await pool.execute(
        `SELECT id, node_id, node_type, status, started_at, finished_at,
                LEFT(COALESCE(error, ''), 200) AS error_preview
         FROM workflow_run_steps
         WHERE run_id = ?
         ORDER BY started_at
         LIMIT 80`,
        [workflowRunId]
      );
      const discoverySteps = [];
      const sheetsSteps = [];
      const enrichmentSteps = [];
      for (const step of steps) {
        if (isDiscoveryStep(step) || isSheetsStep(step) || isEnrichmentStep(step)) {
          const [full] = await pool.execute(
            `SELECT input_json, output_json FROM workflow_run_steps WHERE id = ? LIMIT 1`,
            [step.id]
          );
          const row = { ...step, ...(full[0] || {}) };
          if (isDiscoveryStep(step)) discoverySteps.push(extractDiscoveryMeta(row));
          if (isSheetsStep(step)) {
            const out = parseJson(row.output_json) || {};
            const input = parseJson(row.input_json) || {};
            sheetsSteps.push({
              nodeId: step.node_id,
              status: step.status,
              started_at: step.started_at,
              finished_at: step.finished_at,
              error: step.error_preview || null,
              sheetTitle:
                input?.parameters?.sheetTitle ||
                input?.sheetTitle ||
                out?.sheetTitle ||
                null,
              spreadsheetId:
                input?.parameters?.spreadsheetId || input?.spreadsheetId || null,
            });
          }
          if (isEnrichmentStep(step)) {
            const out = parseJson(row.output_json) || {};
            const meta = out.providerMeta || out.output?.providerMeta || out;
            enrichmentSteps.push({
              nodeId: step.node_id,
              status: step.status,
              started_at: step.started_at,
              finished_at: step.finished_at,
              error: step.error_preview || null,
              profileActorRuns:
                meta.profileActorRuns ??
                out.profileActorRuns ??
                meta?.apify?.profileActorRuns ??
                null,
              companyActorRuns:
                meta.companyActorRuns ?? out.companyActorRuns ?? null,
              enriched: meta.enriched ?? out.enriched ?? null,
              skipped: meta.skipped ?? out.skipped ?? null,
              skippedPaidEnrichment:
                meta.skippedPaidEnrichment ??
                out.skippedPaidEnrichment ??
                null,
              cacheHits: meta.cacheHits ?? out.cacheHits ?? null,
              urlsRequested: meta.urlsRequested ?? null,
              note: "Compare profileActorRuns vs unique profile URLs — batch chunk default is 10.",
            });
          }
        }
      }

      let inflight = [];
      try {
        const [rows] = await pool.execute(
          `SELECT search_key, status, apify_run_id, dataset_id,
                  expires_at, updated_at
           FROM workflow_provider_search_inflight
           WHERE updated_at >= ? OR expires_at >= ?
           ORDER BY updated_at DESC
           LIMIT 40`,
          [dbWindowStart, dbWindowStart]
        );
        inflight = rows.map((r) => ({
          search_key: String(r.search_key || "").slice(0, 120),
          status: r.status,
          apify_run_id: r.apify_run_id,
          dataset_id: r.dataset_id,
          expires_at: r.expires_at,
          updated_at: r.updated_at,
        }));
      } catch (e) {
        inflight = [{ error: e.message }];
      }

      report.workflowRun = {
        run: runs[0],
        discoverySteps,
        sheetsSteps,
        enrichmentSteps,
        searchInflightSample: inflight,
      };
    }
  }

  const needApify =
    listActorRuns || scanNoise || inspectKnown || Boolean(apifyRunId);
  let tokenInfo = null;
  if (needApify) {
    tokenInfo = await resolveApifyToken(pool);
    if (!tokenInfo.token) {
      report.apify = {
        status: "BLOCKED",
        reason:
          "No Apify token (credential or APIFY_TOKEN). DB portion above may still be useful.",
      };
    } else {
      report.apifyAuth = {
        source: tokenInfo.source,
        credentialIdPresent: Boolean(tokenInfo.credentialId),
        tokenPresent: true,
      };
    }
  }

  if (tokenInfo?.token && (listActorRuns || scanNoise)) {
    report.mode.push(listActorRuns ? "LIST_ACTOR_RUNS" : null);
    report.mode.push(scanNoise ? "SCAN_NOISE" : null);
    report.mode = report.mode.filter(Boolean);

    const pageResult = await listActorRunsPaginated(tokenInfo.token, {
      windowStart,
      windowEnd,
      pageLimit,
      maxPages: maxListPages,
    });

    const detailed = [];
    for (const r of pageResult.runs) {
      const summary = await summarizeRun(tokenInfo.token, r, {
        scanNoise,
        maxDatasetItems,
      });
      if (modeFilter === "discovery" && summary.modeClass !== "discovery") {
        continue;
      }
      if (
        modeFilter === "enrichment" &&
        summary.modeClass !== "enrichment_profile"
      ) {
        continue;
      }
      detailed.push(summary);
    }

    const discoveryRuns = detailed.filter((x) => x.modeClass === "discovery");
    const enrichmentRuns = detailed.filter(
      (x) => x.modeClass === "enrichment_profile"
    );
    const otherRuns = detailed.filter(
      (x) =>
        x.modeClass !== "discovery" && x.modeClass !== "enrichment_profile"
    );

    const sumUsd = (arr) =>
      arr.reduce(
        (a, r) => a + (Number(r.usageTotalUsd) || 0),
        0
      );

    const singleUrlProfiles = enrichmentRuns.filter(
      (r) => (r.input?.profileUrlCount || 0) <= 1
    );
    const batchedProfiles = enrichmentRuns.filter(
      (r) => (r.input?.profileUrlCount || 0) > 1
    );

    report.actorRunsInWindow = {
      pagination: {
        httpStatus: pageResult.httpStatus,
        pagesFetched: pageResult.pagesFetched,
        pageLimit: pageResult.pageLimit,
        stoppedReason: pageResult.stoppedReason,
        inWindowCount: pageResult.inWindowCount,
      },
      windowStart,
      windowEnd,
      modeFilter,
      discovery: {
        count: discoveryRuns.length,
        usageTotalUsdSum: Number(sumUsd(discoveryRuns).toFixed(5)),
        runs: discoveryRuns,
      },
      enrichmentProfile: {
        count: enrichmentRuns.length,
        usageTotalUsdSum: Number(sumUsd(enrichmentRuns).toFixed(5)),
        singleProfileUrlRuns: singleUrlProfiles.length,
        batchedProfileUrlRuns: batchedProfiles.length,
        expectedBasicPerRunUsd: 0.00305,
        note:
          "DEFAULT_PROFILE_CHUNK=10. Many 1-URL profile-detail runs imply per-item path, incomplete batch prefetch, or cache misses forcing individual starts — investigate OpsAi enrichment step output (profileActorRuns / cacheHits / skippedPaidEnrichment). Do not change enrichment yet.",
        runs: enrichmentRuns,
      },
      other: { count: otherRuns.length, runs: otherRuns },
      combinedUsageTotalUsd: Number(
        (sumUsd(discoveryRuns) + sumUsd(enrichmentRuns) + sumUsd(otherRuns)).toFixed(
          5
        )
      ),
      interpretation: [
        "UsBSj2hRcV6jwQrN5 proves provider dataset noise for Agency-on-board OR group",
        "Profile-detail runs share the same Actor ID — filter by INPUT.mode",
        "Historical IDs kwXynr… / FqyiU… / yeRbS… require INSPECT_KNOWN_RUNS — not auto Sheet14/15",
      ],
    };
  }

  if (tokenInfo?.token && inspectKnown) {
    report.mode.push("INSPECT_KNOWN_RUNS");
    const known = [];
    for (const k of KNOWN_ACTOR_RUNS) {
      const summary = await summarizeRun(
        tokenInfo.token,
        { id: k.id },
        { scanNoise: true, maxDatasetItems }
      );
      known.push({
        ...summary,
        attributionNote: k.note,
        sheetAttribution: k.sheetAttribution,
      });
    }
    report.knownActorRuns = known;
  }

  if (tokenInfo?.token && apifyRunId) {
    report.mode.push("APIFY_RUN");
    const summary = await summarizeRun(
      tokenInfo.token,
      { id: apifyRunId },
      { scanNoise: true, maxDatasetItems }
    );
    report.apifyRun = summary;
  }

  // Offline enrichment expenditure analysis (code-path, no live mutation).
  report.enrichmentExpenditureAnalysis = {
    status: "CODE_PATH_ANALYSIS",
    observedWindowPattern: {
      profileDetailRuns: 20,
      perRunUsd: 0.00305,
      combinedProfileUsd: 0.061,
      discoveryUsd: 0.01005,
      listedTotalUsd: 0.07105,
    },
    pricingMatch: {
      actorStartUsd: 0.00005,
      profileBasicUsd: 0.003,
      sum: 0.00305,
      match: "PASS — matches PROFILE_ACTOR basic + start",
    },
    batching: {
      defaultChunk: 10,
      expectedIfBatched:
        "≤3 Actor starts for ≤25 unique profile URLs (chunk 10)",
      observedHypothesis:
        "20 separate profile-detail runs ≈ 20 URLs with chunk size 1 OR sequential single-URL fallback after batch failure/soft-fail",
      verifyOnProd:
        "WORKFLOW_RUN enrichment step: profileActorRuns, urlsRequested, cacheHits, skippedPaidEnrichment, lastRun input.profileUrls length",
    },
    skipProtections: {
      shouldSkipPaidEnrichment: [
        "salesOutputEligible === false",
        "marketExclusion.exclude === true",
        "classification in recruitment|seller_promo|informational|irrelevant",
      ],
      note:
        "All Retrieved Posts keeps irrelevant rows with rejectionSkipped — skip only applies when classification metadata is present before enrichment. If classification missing or candidateOpportunity forced, irrelevant posts may still enrich.",
      status: "NOT_VERIFIED_ON_PROD_OUTPUT",
    },
    cache: {
      durableProfileCache: true,
      companyMissCooldown: "6h __opsaiCompanyMiss",
      question:
        "Whether compatible cache entries existed for these 20 URLs — requires workflow_enrichment_cache audit on VPS",
    },
    doNotChange: "Enrichment behaviour unchanged in this milestone.",
  };

  console.log(JSON.stringify(report, null, 2));
  try {
    await pool.end();
  } catch {
    /* ignore */
  }
  process.exit(0);
})().catch(async (err) => {
  console.log(
    JSON.stringify(
      {
        status: "ERROR",
        message: err?.message || String(err),
        stack: String(err?.stack || "").split("\n").slice(0, 6),
      },
      null,
      2
    )
  );
  process.exit(1);
});
