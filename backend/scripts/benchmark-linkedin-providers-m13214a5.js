/**
 * M13.2.14A.5 — Controlled LinkedIn discovery provider benchmark.
 *
 * Default: DRY-RUN (plans inputs, estimates spend, starts ZERO Actors).
 * Live: requires explicit dual approval env flags. No enrichment / Sheets / AI.
 *
 *   node scripts/benchmark-linkedin-providers-m13214a5.js
 *   node scripts/benchmark-linkedin-providers-m13214a5.js --dry-run
 *
 *   BENCHMARK_LIVE_APPROVED=1 CONFIRM_SPEND_USD=3 \
 *     node scripts/benchmark-linkedin-providers-m13214a5.js --live
 *
 * Optional:
 *   APIFY_TOKEN=…                 (or resolve from workflow_credentials)
 *   REFERENCE_POST_URLS=url1,url2 (manual genuine URLs for recall)
 *   MAX_SPEND_USD=3 MAX_STARTS=8 MAX_POSTS=15
 *   OUTPUT_DIR=…                  (default: scripts/output/m13214a5-benchmark)
 *
 * Enforceable spend: Apify run query maxTotalChargeUsd + maxItems (not Actor input).
 * Input maxPosts alone is NOT treated as a spend guarantee.
 */

require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");

const CONFIG_PATH = path.join(
  __dirname,
  "fixtures",
  "m13214a42-provider-benchmark.json"
);

const SCRAPEFORGE = {
  id: "scrapeforge",
  actorId: "kTfhD8wSCMRXlhNmE",
  actorUsernameName: "scrapeforge~linkedin-all-in-one",
  build: "1.0.33",
  memoryMbytes: 1024,
  pricing: {
    model: "PAY_PER_EVENT",
    actorStartPerGbUsd: 0.00005,
    postUsd: 0.001,
  },
};

const CORNERSIGHT = {
  id: "cornersight",
  actorId: "m1B2MnSgdKrjNCbeq",
  actorUsernameName: "cornersight~linkedin-post-search",
  build: "0.1.18",
  memoryMbytes: 512,
  pricing: {
    model: "PAY_PER_EVENT",
    actorStartPerGbUsd: 0,
    postUsd: 0.0007,
  },
};

const args = process.argv.slice(2);
const wantLive = args.includes("--live");
const wantDry =
  args.includes("--dry-run") ||
  (!wantLive && String(process.env.BENCHMARK_LIVE_APPROVED || "") !== "1");

const MAX_SPEND_USD = Math.min(
  Number(process.env.MAX_SPEND_USD) || 3,
  3
);
const MAX_STARTS = Math.min(Number(process.env.MAX_STARTS) || 8, 8);
const MAX_POSTS = Math.min(Number(process.env.MAX_POSTS) || 15, 15);

const REFERENCE_URLS = String(process.env.REFERENCE_POST_URLS || "")
  .split(/[\s,]+/)
  .map((s) => s.trim())
  .filter(Boolean);

const OUTPUT_DIR =
  process.env.OUTPUT_DIR ||
  path.join(__dirname, "output", "m13214a5-benchmark");

const redact = (value, max = 280) => {
  let s = String(value || "")
    .replace(/[\uD800-\uDFFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  s = s
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]")
    .replace(/\+?\d[\d\s().-]{8,}\d/g, "[phone]");
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

const loadConfig = () => {
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  return raw;
};

const estimateScrapeforgeCharge = (maxPosts) => {
  const gb = Math.max(1, Math.ceil(SCRAPEFORGE.memoryMbytes / 1024));
  return (
    SCRAPEFORGE.pricing.actorStartPerGbUsd * gb +
    SCRAPEFORGE.pricing.postUsd * maxPosts
  );
};

const estimateCornersightCharge = (maxPosts) =>
  CORNERSIGHT.pricing.postUsd * maxPosts;

const buildPlan = (cfg) => {
  const keywords = cfg.keywords || [];
  const jobs = [];

  for (const kw of keywords) {
    jobs.push({
      label: `scrapeforge_individual_${jobs.length + 1}`,
      provider: "scrapeforge",
      kind: "individual",
      phrase: kw,
      actorId: SCRAPEFORGE.actorId,
      input: {
        mode: "post-search",
        search: /\s/.test(kw) ? `"${kw}"` : kw,
        postedLimit: "24h",
        sortBy: "date",
        maxPosts: MAX_POSTS,
      },
      maxItems: MAX_POSTS,
      estimatedUsd: estimateScrapeforgeCharge(MAX_POSTS),
    });
  }

  for (const kw of keywords) {
    jobs.push({
      label: `cornersight_individual_${jobs.length + 1}`,
      provider: "cornersight",
      kind: "individual",
      phrase: kw,
      actorId: CORNERSIGHT.actorId,
      input: {
        keywords: [/\s/.test(kw) ? `"${kw}"` : kw],
        datePosted: "PAST_24_HOURS",
        sort: "DATE_POSTED",
        maxPosts: MAX_POSTS,
      },
      maxItems: MAX_POSTS,
      estimatedUsd: estimateCornersightCharge(MAX_POSTS),
    });
  }

  // Grouped: one Actor start each (within 8-start budget: 3+3+1+1).
  const groupedOr = keywords
    .map((k) => (/\s/.test(k) ? `"${k}"` : k))
    .join(" OR ");
  jobs.push({
    label: "scrapeforge_grouped_or",
    provider: "scrapeforge",
    kind: "grouped",
    phrase: groupedOr,
    actorId: SCRAPEFORGE.actorId,
    input: {
      mode: "post-search",
      search: groupedOr,
      postedLimit: "24h",
      sortBy: "date",
      maxPosts: MAX_POSTS,
    },
    maxItems: MAX_POSTS,
    estimatedUsd: estimateScrapeforgeCharge(MAX_POSTS),
  });

  // Cornersight: one keyword entry containing OR (avoids per-keyword × maxPosts blow-up).
  jobs.push({
    label: "cornersight_grouped_or",
    provider: "cornersight",
    kind: "grouped",
    phrase: groupedOr,
    actorId: CORNERSIGHT.actorId,
    input: {
      keywords: [groupedOr],
      datePosted: "PAST_24_HOURS",
      sort: "DATE_POSTED",
      maxPosts: MAX_POSTS,
    },
    maxItems: MAX_POSTS,
    estimatedUsd: estimateCornersightCharge(MAX_POSTS),
    note:
      "Single keywords[] element with OR — schema is one search per keyword; avoids 3×maxPosts charge multiplier",
  });

  if (jobs.length > MAX_STARTS) {
    return {
      ok: false,
      blocker: `Plan has ${jobs.length} starts > MAX_STARTS ${MAX_STARTS}`,
      jobs,
    };
  }

  const estimatedTotal = jobs.reduce((a, j) => a + j.estimatedUsd, 0);
  if (estimatedTotal > MAX_SPEND_USD) {
    return {
      ok: false,
      blocker: `Estimated total $${estimatedTotal.toFixed(4)} exceeds MAX_SPEND_USD $${MAX_SPEND_USD}`,
      jobs,
      estimatedTotal,
    };
  }

  return {
    ok: true,
    jobs,
    estimatedTotal,
    maxSpendUsd: MAX_SPEND_USD,
    maxStarts: MAX_STARTS,
    maxPosts: MAX_POSTS,
    chargeEnforcement: {
      platformMaxTotalChargeUsd: true,
      platformMaxItems: true,
      inputMaxPosts: true,
      note:
        "Each live start sets query maxTotalChargeUsd + maxItems. Input maxPosts alone is not a spend guarantee.",
      status: "ENFORCEABLE",
    },
  };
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

const apifyStartRun = async (token, actorId, input, options = {}) => {
  const url = new URL(`https://api.apify.com/v2/acts/${actorId}/runs`);
  url.searchParams.set("timeout", String(options.timeoutSecs || 600));
  url.searchParams.set("memory", String(options.memoryMbytes || 1024));
  url.searchParams.set("build", options.build || "latest");
  if (options.maxItems != null) {
    url.searchParams.set("maxItems", String(options.maxItems));
  }
  if (options.maxTotalChargeUsd != null) {
    url.searchParams.set(
      "maxTotalChargeUsd",
      String(options.maxTotalChargeUsd)
    );
  }
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(input),
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: String(text).slice(0, 300) };
  }
  return { status: res.status, body };
};

const resolveToken = async () => {
  let token = String(process.env.APIFY_TOKEN || "").trim();
  if (token) return { token, source: "env" };
  try {
    const { pool } = require("../config/database");
    const [rows] = await pool.execute(
      `SELECT id, workspace_id FROM workflow_credentials
       WHERE type = 'apify' ORDER BY updated_at DESC LIMIT 1`
    );
    if (!rows[0]) {
      await pool.end().catch(() => {});
      return { token: null, source: null };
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
    return { token, source: "credential" };
  } catch (err) {
    return { token: null, source: null, error: err.message };
  }
};

const mapPost = (row, provider) => {
  const text =
    row.text ||
    row.content ||
    row.postContent ||
    row.commentary ||
    row.description ||
    "";
  const url =
    row.postUrl ||
    row.url ||
    row.linkedinUrl ||
    row.link ||
    row.post_url ||
    null;
  const publishedAt =
    row.postedAt ||
    row.publishedAt ||
    row.postedAtISO ||
    row.date ||
    row.posted_date ||
    null;
  return {
    provider,
    url,
    text: redact(text, 2000),
    textPreview: redact(text, 220),
    publishedAt,
    authorName:
      row.authorName ||
      row.author?.name ||
      row.author?.fullName ||
      null,
    authorHeadline:
      row.authorHeadline || row.author?.headline || null,
    matchedKeyword:
      row.matchedKeyword ||
      row.matchedKeywords ||
      row.keyword ||
      null,
    rawKeys: Object.keys(row || {}).slice(0, 30),
  };
};

const scorePosts = (posts, phrase) => {
  let {
    scoreBuyerRelevance,
  } = require("../services/linkedinLeadDiscovery/buyerRelevance");
  const needle = String(phrase || "")
    .toLowerCase()
    .replace(/[“”"]/g, "")
    .replace(/\s+or\s+/gi, " ")
    .trim();
  // For grouped OR, check any original keyword segment.
  const phrases = String(phrase || "")
    .split(/\s+OR\s+/i)
    .map((p) => p.replace(/^"|"$/g, "").trim().toLowerCase())
    .filter(Boolean);

  const counts = {
    total: posts.length,
    uniqueUrls: 0,
    phraseExact: 0,
    classifier: {
      direct_buyer: 0,
      potential_buyer: 0,
      partnership: 0,
      recruitment: 0,
      seller_promo: 0,
      informational: 0,
      irrelevant: 0,
    },
    classifierNote:
      "Classifier labels are observation only — not confirmed genuine buyer intent.",
  };
  const seen = new Set();
  const annotated = [];
  for (const p of posts) {
    const key = String(p.url || p.textPreview || "").toLowerCase();
    if (key && seen.has(key)) {
      annotated.push({ ...p, duplicate: true });
      continue;
    }
    if (key) seen.add(key);
    counts.uniqueUrls = seen.size;
    const hay = String(p.text || "").toLowerCase();
    const phraseHit = phrases.some((ph) => ph.length >= 6 && hay.includes(ph));
    if (phraseHit) counts.phraseExact += 1;
    const scored = scoreBuyerRelevance(
      { content: p.text, author: { name: p.authorName, headline: p.authorHeadline } },
      { categoryIds: ["digital_marketing"] }
    );
    counts.classifier[scored.classification] =
      (counts.classifier[scored.classification] || 0) + 1;
    annotated.push({
      ...p,
      duplicate: false,
      phraseExactMatch: phraseHit,
      classification: scored.classification,
      qualifiedLeadMeta: scored.classification === "direct_buyer",
    });
  }
  counts.duplicates = posts.length - counts.uniqueUrls;
  void needle;
  return { counts, annotated };
};

const recallAgainstReferences = (posts) => {
  if (!REFERENCE_URLS.length) {
    return {
      status: "NOT_VERIFIED",
      reason: "No REFERENCE_POST_URLS supplied",
      hits: [],
    };
  }
  const norm = (u) =>
    String(u || "")
      .toLowerCase()
      .replace(/\?.*$/, "")
      .replace(/\/$/, "");
  const refs = REFERENCE_URLS.map(norm);
  const found = [];
  for (const p of posts) {
    const u = norm(p.url);
    if (refs.some((r) => u && (u === r || u.includes(r) || r.includes(u)))) {
      found.push(p.url);
    }
  }
  return {
    status: "MEASURED",
    referenceCount: REFERENCE_URLS.length,
    hitCount: found.length,
    hits: found,
    missCount: REFERENCE_URLS.length - found.length,
  };
};

const waitForRun = async (token, runId, { maxWaitMs = 10 * 60 * 1000 } = {}) => {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    const detail = await apifyGet(token, `/actor-runs/${runId}`);
    const data = detail.body?.data || detail.body || {};
    const status = data.status;
    if (
      status === "SUCCEEDED" ||
      status === "FAILED" ||
      status === "ABORTED" ||
      status === "TIMED-OUT"
    ) {
      return data;
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  throw new Error(`Run ${runId} wait timeout`);
};

const verifySchemasLive = async (token) => {
  const out = { scrapeforge: null, cornersight: null };
  for (const [key, actorId] of [
    ["scrapeforge", SCRAPEFORGE.actorId],
    ["cornersight", CORNERSIGHT.actorId],
  ]) {
    const res = await apifyGet(token, `/acts/${actorId}`);
    const data = res.body?.data || {};
    const pricing = Array.isArray(data.pricingInfos)
      ? data.pricingInfos[data.pricingInfos.length - 1]
      : null;
    out[key] = {
      httpStatus: res.status,
      id: data.id,
      title: data.title,
      build: data.taggedBuilds?.latest?.buildNumber || null,
      pricingModel: pricing?.pricingModel || null,
      events: pricing?.pricingPerEvent?.actorChargeEvents
        ? Object.keys(pricing.pricingPerEvent.actorChargeEvents)
        : [],
    };
  }
  return out;
};

(async () => {
  const cfg = loadConfig();
  const plan = buildPlan(cfg);

  const report = {
    milestone: "M13.2.14A.5",
    mode: wantDry || !wantLive ? "DRY_RUN" : "LIVE",
    timestamp: new Date().toISOString(),
    configPath: CONFIG_PATH,
    historicalBaseline: cfg.historicalBaseline || null,
    schemasVerifiedOffline: {
      scrapeforge: {
        actorId: SCRAPEFORGE.actorId,
        build: SCRAPEFORGE.build,
        searchField: "search (string, boolean supported)",
        postedLimit: "24h|week|month",
        sortBy: "date|relevance",
        maxPosts:
          "caps posts/reactions/comments/profiles by mode — also used for profile-detail",
        pricing: SCRAPEFORGE.pricing,
        chargeCap: "Apify run query maxTotalChargeUsd + maxItems",
      },
      cornersight: {
        actorId: CORNERSIGHT.actorId,
        build: CORNERSIGHT.build,
        keywordsField: "keywords[] — one search per keyword; AND/OR/quotes",
        datePosted: "PAST_24_HOURS|PAST_WEEK|PAST_MONTH",
        sort: "RELEVANCE|DATE_POSTED",
        maxPosts: "per keyword (1–2000)",
        pricing: CORNERSIGHT.pricing,
        chargeCap:
          "Apify maxTotalChargeUsd (docs: actor stops cleanly at budget)",
      },
    },
    plan,
    referenceRecall: REFERENCE_URLS.length
      ? { supplied: REFERENCE_URLS.length }
      : { status: "NOT_VERIFIED", reason: "No REFERENCE_POST_URLS" },
    results: [],
    totals: null,
    decisionCriteria: cfg.decisionCriteria,
    blockers: [],
  };

  if (!plan.ok) {
    report.blockers.push(plan.blocker);
    console.log(JSON.stringify(report, null, 2));
    process.exit(2);
  }

  if (wantLive && String(process.env.BENCHMARK_LIVE_APPROVED || "") !== "1") {
    report.blockers.push(
      "LIVE blocked: set BENCHMARK_LIVE_APPROVED=1 (dry-run is default)"
    );
  }
  if (wantLive) {
    const confirm = Number(process.env.CONFIRM_SPEND_USD);
    if (confirm !== MAX_SPEND_USD) {
      report.blockers.push(
        `LIVE blocked: CONFIRM_SPEND_USD must equal ${MAX_SPEND_USD} (got ${process.env.CONFIRM_SPEND_USD || "unset"})`
      );
    }
  }

  if (wantDry || report.blockers.length || !wantLive) {
    report.mode = "DRY_RUN";
    report.dryRunSummary = {
      actorStartsPlanned: plan.jobs.length,
      maxStarts: MAX_STARTS,
      estimatedTotalUsd: Number(plan.estimatedTotal.toFixed(5)),
      maxSpendUsd: MAX_SPEND_USD,
      chargeEnforcement: plan.chargeEnforcement,
      jobs: plan.jobs.map((j) => ({
        label: j.label,
        provider: j.provider,
        kind: j.kind,
        input: j.input,
        maxItems: j.maxItems,
        maxTotalChargeUsd: Number((j.estimatedUsd * 1.15).toFixed(5)),
        estimatedUsd: Number(j.estimatedUsd.toFixed(5)),
      })),
      liveCommand: [
        "cd /var/www/opsai.socialchamps.com/source/backend",
        "# after copying benchmark script + fixture",
        "BENCHMARK_LIVE_APPROVED=1 CONFIRM_SPEND_USD=3 APIFY_TOKEN=… \\",
        "  node scripts/benchmark-linkedin-providers-m13214a5.js --live",
      ],
      note: "No Actors started in DRY_RUN.",
    };
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const outFile = path.join(OUTPUT_DIR, "dry-run-report.json");
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
    report.wrote = outFile;
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.blockers.length && wantLive ? 2 : 0);
  }

  // ---- LIVE path (only after dual approval) ----
  const tokenInfo = await resolveToken();
  if (!tokenInfo.token) {
    console.log(
      JSON.stringify(
        {
          status: "BLOCKED",
          reason: "APIFY_TOKEN / credential required for live benchmark",
        },
        null,
        2
      )
    );
    process.exit(2);
  }

  report.schemasLive = await verifySchemasLive(tokenInfo.token);

  let spent = 0;
  let starts = 0;
  const allAnnotated = [];

  for (const job of plan.jobs) {
    const remaining = MAX_SPEND_USD - spent;
    const perRunCap = Math.min(job.estimatedUsd * 1.15, remaining);
    if (perRunCap < job.estimatedUsd * 0.5) {
      report.blockers.push(
        `Hard stop before ${job.label}: remaining $${remaining.toFixed(4)} < required`
      );
      break;
    }
    if (starts >= MAX_STARTS) {
      report.blockers.push("Hard stop: MAX_STARTS reached");
      break;
    }

    const memory =
      job.provider === "scrapeforge"
        ? SCRAPEFORGE.memoryMbytes
        : CORNERSIGHT.memoryMbytes;
    const build =
      job.provider === "scrapeforge" ? SCRAPEFORGE.build : CORNERSIGHT.build;

    const t0 = Date.now();
    const started = await apifyStartRun(tokenInfo.token, job.actorId, job.input, {
      memoryMbytes: memory,
      build,
      maxItems: job.maxItems,
      maxTotalChargeUsd: Number(perRunCap.toFixed(5)),
      timeoutSecs: 600,
    });
    starts += 1;

    if (started.status >= 400) {
      report.results.push({
        label: job.label,
        error: started.body?.error || started.body,
        httpStatus: started.status,
        input: job.input,
      });
      continue;
    }

    const runData = started.body?.data || started.body || {};
    const runId = runData.id;
    let finished;
    try {
      finished = await waitForRun(tokenInfo.token, runId);
    } catch (err) {
      report.results.push({
        label: job.label,
        runId,
        error: err.message,
        input: job.input,
      });
      continue;
    }

    const usage = Number(finished.usageTotalUsd) || 0;
    spent += usage;
    const datasetId = finished.defaultDatasetId;
    let items = [];
    if (datasetId) {
      const ds = await apifyGet(
        tokenInfo.token,
        `/datasets/${datasetId}/items`,
        { limit: MAX_POSTS + 5, clean: 1, format: "json" }
      );
      items = Array.isArray(ds.body) ? ds.body : ds.body?.data?.items || [];
    }
    const mapped = items.map((row) => mapPost(row, job.provider));
    const scored = scorePosts(mapped, job.phrase);
    const recall = recallAgainstReferences(mapped);
    allAnnotated.push(...scored.annotated);

    const genuineMeta = scored.counts.classifier.direct_buyer || 0;
    report.results.push({
      label: job.label,
      provider: job.provider,
      kind: job.kind,
      input: job.input,
      runId,
      datasetId,
      status: finished.status,
      durationMs: Date.now() - t0,
      usageTotalUsd: usage,
      spentCumulativeUsd: Number(spent.toFixed(5)),
      rawPostCount: mapped.length,
      uniquePostCount: scored.counts.uniqueUrls,
      phraseExactMatches: scored.counts.phraseExact,
      classifierObservation: scored.counts.classifier,
      classifierNote: scored.counts.classifierNote,
      duplicates: scored.counts.duplicates,
      publicationDates: mapped.map((m) => m.publishedAt).filter(Boolean),
      recall,
      costPerClassifierDirectBuyer:
        genuineMeta > 0 ? Number((usage / genuineMeta).toFixed(5)) : null,
      posts: scored.annotated.map((p) => ({
        url: p.url,
        textPreview: p.textPreview,
        publishedAt: p.publishedAt,
        phraseExactMatch: p.phraseExactMatch,
        classification: p.classification,
        duplicate: p.duplicate,
      })),
    });
  }

  report.totals = {
    actorStarts: starts,
    spentUsd: Number(spent.toFixed(5)),
    maxSpendUsd: MAX_SPEND_USD,
    remainingUsd: Number((MAX_SPEND_USD - spent).toFixed(5)),
    recallOverall: recallAgainstReferences(allAnnotated),
  };

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const outFile = path.join(
    OUTPUT_DIR,
    `live-report-${Date.now()}.json`
  );
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  report.wrote = outFile;
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
})().catch((err) => {
  console.log(
    JSON.stringify(
      { status: "ERROR", message: err?.message || String(err) },
      null,
      2
    )
  );
  process.exit(1);
});
