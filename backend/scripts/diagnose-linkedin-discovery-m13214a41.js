/**
 * M13.2.14A.4.1 — Read-only production diagnostic for LinkedIn Lead Discovery.
 *
 * Does NOT start Actors. Does NOT write Sheets. Does NOT mutate workflows.
 * Uses MySQL SELECTs + Apify GET-only endpoints.
 *
 * Never prints API tokens, credential secrets, emails, or phone numbers.
 *
 * Usage (on production VPS, from deployed backend with .env / DB access):
 *
 *   # 1) Identify Dec 14 runs near Sheet14 / Sheet15 export times
 *   LINKEDIN_DISCOVERY_DIAG=1 FIND_RUNS=1 \
 *     node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 *   # 2) Inspect one OpsAi workflow run (discovery step + planned searches)
 *   LINKEDIN_DISCOVERY_DIAG=1 WORKFLOW_RUN_ID=<uuid> \
 *     node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 *   # 3) List scrapeforge Actor runs in a UTC window (GET only)
 *   LINKEDIN_DISCOVERY_DIAG=1 LIST_ACTOR_RUNS=1 \
 *     WINDOW_START=2026-12-14T05:00:00.000Z \
 *     WINDOW_END=2026-12-14T07:00:00.000Z \
 *     node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 *   # 4) Inspect one Apify run INPUT + dataset sample (GET only)
 *   LINKEDIN_DISCOVERY_DIAG=1 APIFY_RUN_ID=<actorRunId> \
 *     node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 *   # 5) Scan datasets for known noise tokens (EMA / ESA / FSA / Pompano)
 *   LINKEDIN_DISCOVERY_DIAG=1 SCAN_NOISE=1 \
 *     WINDOW_START=2026-12-14T05:00:00.000Z \
 *     WINDOW_END=2026-12-14T07:00:00.000Z \
 *     node scripts/diagnose-linkedin-discovery-m13214a41.js
 *
 * Optional: WORKSPACE_ID, APIFY_TOKEN (only if credential row unavailable),
 *           SHEET14_TS / SHEET15_TS overrides, MAX_DATASET_ITEMS (default 200).
 */

require("dotenv").config();

const APPROVED = String(process.env.LINKEDIN_DISCOVERY_DIAG || "") === "1";
const ACTOR_ID = "kTfhD8wSCMRXlhNmE";
const ACTOR_NAME = "scrapeforge~linkedin-all-in-one";

const SHEET14_TS =
  process.env.SHEET14_TS || "2026-12-14T05:41:30.730Z";
const SHEET15_TS =
  process.env.SHEET15_TS || "2026-12-14T06:22:16.760Z";
const FAILED_RUN =
  process.env.KNOWN_FAILED_RUN || "8445e85a-94ba-4e08-9b93-caee5833183c";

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

const printHelp = () => {
  console.log(
    JSON.stringify(
      {
        status: "BLOCKED",
        reason:
          "Set LINKEDIN_DISCOVERY_DIAG=1 plus FIND_RUNS, WORKFLOW_RUN_ID, LIST_ACTOR_RUNS, APIFY_RUN_ID, and/or SCAN_NOISE.",
        actor: { id: ACTOR_ID, name: ACTOR_NAME },
        sheetAnchors: {
          sheet14: SHEET14_TS,
          sheet15: SHEET15_TS,
          knownFailedRun: FAILED_RUN,
          note:
            "Sheet14/15 timestamps are export/execution markers — not proof of a single shared workflow_run id. Identify runs by started_at/finished_at proximity and discovery item counts (≈65 / ≈52).",
        },
        vpsCommands: [
          "cd /var/www/<opsai-host>/source/backend || cd ~/opsai/source/backend",
          "git -C ../.. rev-parse HEAD 2>/dev/null; git -C /var/www/<opsai-host>/gitsource rev-parse HEAD; git -C /var/www/<opsai-host>/source rev-parse HEAD 2>/dev/null || true",
          "LINKEDIN_DISCOVERY_DIAG=1 FIND_RUNS=1 node scripts/diagnose-linkedin-discovery-m13214a41.js",
          "LINKEDIN_DISCOVERY_DIAG=1 WORKFLOW_RUN_ID=<uuid-from-find> node scripts/diagnose-linkedin-discovery-m13214a41.js",
          "LINKEDIN_DISCOVERY_DIAG=1 LIST_ACTOR_RUNS=1 WINDOW_START=2026-12-14T05:00:00.000Z WINDOW_END=2026-12-14T07:00:00.000Z node scripts/diagnose-linkedin-discovery-m13214a41.js",
          "LINKEDIN_DISCOVERY_DIAG=1 APIFY_RUN_ID=<id> node scripts/diagnose-linkedin-discovery-m13214a41.js",
          "LINKEDIN_DISCOVERY_DIAG=1 SCAN_NOISE=1 WINDOW_START=2026-12-14T05:00:00.000Z WINDOW_END=2026-12-14T07:00:00.000Z node scripts/diagnose-linkedin-discovery-m13214a41.js",
        ],
        mysqlFallback: [
          "SELECT id, status, started_at, finished_at, LEFT(error,120) AS err FROM workflow_runs WHERE started_at BETWEEN '2026-12-14 04:30:00' AND '2026-12-14 07:30:00' OR finished_at BETWEEN '2026-12-14 04:30:00' AND '2026-12-14 07:30:00' ORDER BY COALESCE(finished_at, started_at);",
          "SELECT id, run_id, node_id, node_type, status, started_at, finished_at FROM workflow_run_steps WHERE run_id IN (...) AND (node_type LIKE '%linkedin%' OR node_id LIKE 'linkedinLead%' OR node_type LIKE '%googleSheets%' OR node_id LIKE 'googleSheets%') ORDER BY started_at;",
          "SELECT search_key, status, apify_run_id, dataset_id, expires_at FROM workflow_provider_search_inflight WHERE updated_at >= '2026-12-14' OR expires_at >= '2026-12-14' LIMIT 50;",
        ],
        evidenceGap:
          "Discovery providerMeta historically stores planned selectedKeywords / estimatedSearchCoverage.actorSearches but often omits per-batch Apify runId/datasetId. Confirm actual INPUT via Apify GET /actor-runs/{id} (options.input).",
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

const apifyGet = async (token, path, query = {}) => {
  const url = new URL(`https://api.apify.com/v2${path}`);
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
  const emptyPhrase = list.length - withPhrase;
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
        classification: j._relevance?.classification || j.relevanceStatus || null,
        contentPreview: redactText(content, 160),
      });
    }
  }
  return {
    itemCount: list.length,
    qualifiedLeadTrue: qualified,
    withMatchedPhrases: withPhrase,
    emptyMatchedPhrases: emptyPhrase,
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
  const sheetTitleGuess =
    input?.parameters?.sheetTitle ||
    input?.sheetTitle ||
    out?.sheetTitle ||
    null;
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
    configuredMaxActorRequests: providerMeta.configuredMaxActorRequests ?? null,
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
    inputKeys: Object.keys(input || {}).slice(0, 40),
    sheetTitleGuess,
  };
};

(async () => {
  if (!APPROVED) {
    printHelp();
    process.exit(0);
  }

  const findRuns = String(process.env.FIND_RUNS || "") === "1";
  const listActorRuns = String(process.env.LIST_ACTOR_RUNS || "") === "1";
  const scanNoise = String(process.env.SCAN_NOISE || "") === "1";
  const workflowRunId = String(process.env.WORKFLOW_RUN_ID || "").trim();
  const apifyRunId = String(process.env.APIFY_RUN_ID || "").trim();
  const windowStart =
    process.env.WINDOW_START || "2026-12-14T05:00:00.000Z";
  const windowEnd = process.env.WINDOW_END || "2026-12-14T07:00:00.000Z";
  const maxDatasetItems = Math.min(
    Math.max(Number(process.env.MAX_DATASET_ITEMS) || 200, 1),
    500
  );

  if (!findRuns && !listActorRuns && !scanNoise && !workflowRunId && !apifyRunId) {
    printHelp();
    process.exit(0);
  }

  const { pool } = require("../config/database");
  const report = {
    status: "OK",
    mode: [],
    deployedCommit: null,
    sheetAnchors: { sheet14: SHEET14_TS, sheet15: SHEET15_TS, failedRun: FAILED_RUN },
    evidenceRequired: [
      "OpsAi workflow_run id(s) whose discovery finished near Sheet14/15 timestamps with item counts ≈65 and ≈52",
      "Discovery step executedConfig.selectedQueries + estimatedSearchCoverage.actorSearches",
      "Apify actor-run options.input.search for each scrapeforge run in the same UTC window",
      "Dataset rows matching EMA/ESA/FSA/Pompano with the owning Actor INPUT",
      "Persisted qualifiedLead + _relevance.classification on those rows",
    ],
  };

  try {
    const { execSync } = require("node:child_process");
    report.deployedCommit = String(
      execSync("git rev-parse HEAD", { encoding: "utf8" })
    ).trim();
  } catch {
    report.deployedCommit = "NOT_VERIFIED";
  }

  if (findRuns) {
    report.mode.push("FIND_RUNS");
    const [runs] = await pool.execute(
      `SELECT id, workflow_id, status, started_at, finished_at,
              LEFT(COALESCE(error,''), 160) AS error_preview
       FROM workflow_runs
       WHERE (started_at BETWEEN ? AND ?)
          OR (finished_at BETWEEN ? AND ?)
          OR id = ?
       ORDER BY COALESCE(finished_at, started_at)`,
      [
        "2026-12-14 04:30:00",
        "2026-12-14 07:30:00",
        "2026-12-14 04:30:00",
        "2026-12-14 07:30:00",
        FAILED_RUN,
      ]
    );

    const enriched = [];
    for (const run of runs) {
      const [steps] = await pool.execute(
        `SELECT id, node_id, node_type, status, started_at, finished_at,
                LEFT(COALESCE(error,''), 180) AS error_preview,
                CASE
                  WHEN output_json IS NULL THEN 0
                  WHEN JSON_TYPE(JSON_EXTRACT(output_json, '$.items')) = 'ARRAY'
                    THEN JSON_LENGTH(JSON_EXTRACT(output_json, '$.items'))
                  WHEN JSON_TYPE(JSON_EXTRACT(output_json, '$.output.items')) = 'ARRAY'
                    THEN JSON_LENGTH(JSON_EXTRACT(output_json, '$.output.items'))
                  ELSE NULL
                END AS item_count_guess
         FROM workflow_run_steps
         WHERE run_id = ?
         ORDER BY started_at, created_at`,
        [run.id]
      );
      const discovery = steps.filter(
        (s) =>
          /linkedin/i.test(String(s.node_type || "")) ||
          /^linkedinLead/i.test(String(s.node_id || ""))
      );
      const sheets = steps.filter(
        (s) =>
          /googleSheets|google.?sheets/i.test(String(s.node_type || "")) ||
          /^googleSheets/i.test(String(s.node_id || ""))
      );
      const ms14 = Math.abs(
        new Date(run.finished_at || run.started_at).getTime() -
          Date.parse(SHEET14_TS)
      );
      const ms15 = Math.abs(
        new Date(run.finished_at || run.started_at).getTime() -
          Date.parse(SHEET15_TS)
      );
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
        discoverySteps: discovery.map((s) => ({
          node_id: s.node_id,
          status: s.status,
          started_at: s.started_at,
          finished_at: s.finished_at,
          item_count_guess: s.item_count_guess,
          error_preview: s.error_preview || null,
        })),
        sheetsSteps: sheets.map((s) => ({
          node_id: s.node_id,
          status: s.status,
          started_at: s.started_at,
          finished_at: s.finished_at,
          error_preview: s.error_preview || null,
        })),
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
      window: "2026-12-14 04:30–07:30 UTC (DB local interpretation)",
      count: enriched.length,
      runs: enriched,
      procedure: [
        "Prefer runs where discovery item_count_guess matches Sheet14=65 or Sheet15=52",
        "Do not assume FAILED_RUN 8445e85a… produced both later sheet exports",
        "Confirm Sheets node finished_at ≈ sheet export timestamp",
        "Then re-run with WORKFLOW_RUN_ID=<chosen>",
      ],
    };
  }

  if (workflowRunId) {
    report.mode.push("WORKFLOW_RUN");
    const [runs] = await pool.execute(
      `SELECT id, workflow_id, status, started_at, finished_at,
              LEFT(COALESCE(error,''), 200) AS error_preview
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
        `SELECT * FROM workflow_run_steps WHERE run_id = ? ORDER BY started_at, created_at`,
        [workflowRunId]
      );
      const discoverySteps = [];
      const sheetsSteps = [];
      for (const step of steps) {
        const isDiscovery =
          /linkedin/i.test(String(step.node_type || "")) ||
          /^linkedinLead/i.test(String(step.node_id || ""));
        const isSheets =
          /googleSheets|google.?sheets/i.test(String(step.node_type || "")) ||
          /^googleSheets/i.test(String(step.node_id || ""));
        if (isDiscovery) discoverySteps.push(extractDiscoveryMeta(step));
        if (isSheets) {
          const out = parseJson(step.output_json) || {};
          const input = parseJson(step.input_json) || {};
          sheetsSteps.push({
            nodeId: step.node_id,
            status: step.status,
            started_at: step.started_at,
            finished_at: step.finished_at,
            error: step.error ? String(step.error).slice(0, 240) : null,
            sheetTitle:
              input?.parameters?.sheetTitle ||
              input?.sheetTitle ||
              out?.sheetTitle ||
              null,
            spreadsheetId:
              input?.parameters?.spreadsheetId ||
              input?.spreadsheetId ||
              null,
            note:
              "If sheetTitle is SEO,GEO,AEO but live tab is SEO, A1 parse fails — update node destination only.",
          });
        }
      }

      let inflight = [];
      try {
        const [rows] = await pool.execute(
          `SELECT search_key, status, apify_run_id, dataset_id, workspace_id,
                  expires_at, updated_at
           FROM workflow_provider_search_inflight
           WHERE updated_at >= '2026-12-14' OR expires_at >= '2026-12-14'
           ORDER BY updated_at DESC
           LIMIT 40`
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
        searchInflightSample: inflight,
        gap:
          "If plannedActorSearches exist but Apify run IDs are missing, use LIST_ACTOR_RUNS / SCAN_NOISE against the Actor API window.",
      };
    }
  }

  const needApify = listActorRuns || scanNoise || Boolean(apifyRunId);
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
        tokenValue: undefined,
      };
    }
  }

  if (tokenInfo?.token && (listActorRuns || scanNoise)) {
    report.mode.push(listActorRuns ? "LIST_ACTOR_RUNS" : null);
    report.mode.push(scanNoise ? "SCAN_NOISE" : null);
    report.mode = report.mode.filter(Boolean);

    const listed = await apifyGet(tokenInfo.token, `/acts/${ACTOR_ID}/runs`, {
      limit: 50,
      desc: 1,
    });
    const items = listed.body?.data?.items || listed.body?.items || [];
    const startMs = Date.parse(windowStart);
    const endMs = Date.parse(windowEnd);
    const inWindow = (Array.isArray(items) ? items : []).filter((r) => {
      const t = Date.parse(r.startedAt || r.finishedAt || 0);
      return Number.isFinite(t) && t >= startMs && t <= endMs;
    });

    const runSummaries = [];
    for (const r of inWindow.slice(0, 25)) {
      const detail = await apifyGet(tokenInfo.token, `/actor-runs/${r.id}`);
      const data = detail.body?.data || detail.body || {};
      const input = data.options?.input || data.input || data?.data?.input || null;
      // Apify stores run input under GET /actor-runs/:id → often need dedicated key
      let resolvedInput = input;
      if (!resolvedInput) {
        const keyRes = await apifyGet(
          tokenInfo.token,
          `/actor-runs/${r.id}/key-value-store`
        );
        const storeId =
          keyRes.body?.data?.id ||
          data.defaultKeyValueStoreId ||
          null;
        if (storeId) {
          const inp = await apifyGet(
            tokenInfo.token,
            `/key-value-stores/${storeId}/records/INPUT`
          );
          if (inp.status === 200) resolvedInput = inp.body;
        }
      }

      const usage = data.usageTotalUsd ?? data.stats?.costUsd ?? null;
      const datasetId = data.defaultDatasetId || r.defaultDatasetId || null;
      let itemCount = null;
      let noiseHits = [];
      if (scanNoise && datasetId) {
        const ds = await apifyGet(
          tokenInfo.token,
          `/datasets/${datasetId}/items`,
          { limit: maxDatasetItems, clean: 1, format: "json" }
        );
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

      runSummaries.push({
        apifyRunId: r.id,
        status: r.status || data.status,
        startedAt: r.startedAt || data.startedAt,
        finishedAt: r.finishedAt || data.finishedAt,
        buildId: r.buildId || data.buildId || null,
        buildNumber: data.buildNumber || null,
        defaultDatasetId: datasetId,
        usageTotalUsd: usage,
        input: resolvedInput
          ? {
              mode: resolvedInput.mode || null,
              search: resolvedInput.search || null,
              postedLimit: resolvedInput.postedLimit || null,
              sortBy: resolvedInput.sortBy || null,
              maxPosts: resolvedInput.maxPosts || null,
              contentType: resolvedInput.contentType || null,
            }
          : null,
        datasetItemSampleCount: itemCount,
        noiseHits: noiseHits.slice(0, 30),
        noiseHitCount: noiseHits.length,
      });
    }

    report.actorRunsInWindow = {
      httpStatus: listed.status,
      windowStart,
      windowEnd,
      listedTotal: Array.isArray(items) ? items.length : 0,
      inWindowCount: inWindow.length,
      runs: runSummaries,
      interpretation: [
        "Match each noiseHit.url to its owning input.search string",
        "If search is a quoted OR group containing Agency on board, record that hypothesis",
        "If search quotes are present but content has only the token agency, treat as provider phrase weakness (still needs this evidence)",
        "Cache reuse: identical search+postedLimit+sortBy+maxItems within TTL may share runId — check timing.reuseSource in OpsAi if present",
      ],
    };
  }

  if (tokenInfo?.token && apifyRunId) {
    report.mode.push("APIFY_RUN");
    const detail = await apifyGet(tokenInfo.token, `/actor-runs/${apifyRunId}`);
    const data = detail.body?.data || detail.body || {};
    let resolvedInput = data.options?.input || null;
    const storeId = data.defaultKeyValueStoreId;
    if (!resolvedInput && storeId) {
      const inp = await apifyGet(
        tokenInfo.token,
        `/key-value-stores/${storeId}/records/INPUT`
      );
      if (inp.status === 200) resolvedInput = inp.body;
    }
    const datasetId = data.defaultDatasetId || null;
    let items = [];
    if (datasetId) {
      const ds = await apifyGet(
        tokenInfo.token,
        `/datasets/${datasetId}/items`,
        { limit: maxDatasetItems, clean: 1, format: "json" }
      );
      items = Array.isArray(ds.body) ? ds.body : ds.body?.data?.items || [];
    }
    report.apifyRun = {
      apifyRunId,
      httpStatus: detail.status,
      status: data.status,
      startedAt: data.startedAt,
      finishedAt: data.finishedAt,
      buildId: data.buildId,
      usageTotalUsd: data.usageTotalUsd ?? null,
      input: resolvedInput
        ? {
            mode: resolvedInput.mode,
            search: resolvedInput.search,
            postedLimit: resolvedInput.postedLimit,
            sortBy: resolvedInput.sortBy,
            maxPosts: resolvedInput.maxPosts,
          }
        : null,
      datasetId,
      itemCount: items.length,
      itemPreviews: items.slice(0, 15).map((row) => ({
        url: row.url || row.postUrl || row.linkedinUrl || null,
        preview: redactText(row.text || row.content || row.postContent || "", 160),
        noise: NOISE_NEEDLES.filter((n) =>
          `${row.text || ""} ${row.content || ""}`.toLowerCase().includes(n)
        ),
      })),
    };
  }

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
        stack: String(err?.stack || "").split("\n").slice(0, 4),
      },
      null,
      2
    )
  );
  process.exit(1);
});
