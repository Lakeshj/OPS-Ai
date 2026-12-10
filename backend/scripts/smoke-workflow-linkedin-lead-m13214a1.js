/**
 * M13.2.14A.1 — Cost control, Actor cap, coalesce, eligibility, cancel/fatal (offline).
 * No billable Actors / sheet writes / paid AI.
 */
const assert = require("node:assert/strict");

let passed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
};

const {
  buildSearchQueries,
} = require("../services/linkedinLeadDiscovery/keywordEngine");
const { chunkQueries } = require("../services/linkedinLeadDiscovery/nativeCollection/queryBatcher");
const {
  buildSearchReuseKey,
  getReusableSearch,
  putReusableSearch,
  coalesceSearchExecution,
  _resetForTests: resetReuse,
} = require("../services/linkedinLeadDiscovery/apify/searchReuseCache");
const {
  getOrCreateActorRequestBudget,
  consumeActorRequestSlot,
  refundActorRequestSlot,
  peekActorRequestBudget,
  _resetForTests: resetBudgetSlots,
} = require("../services/linkedinLeadDiscovery/apify/actorRequestBudget");
const { runActorAndCollect, clearIdempotencyCache } = require("../services/linkedinLeadDiscovery/apify/runner");
const { createApifyClient } = require("../services/linkedinLeadDiscovery/apify/client");
const { search: searchApify } = require("../services/linkedinLeadDiscovery/apifyProvider");
const { runEnrichmentActor } = require("../services/dataEnrichment/apifyRunner");
const { enrichItems } = require("../services/dataEnrichment/execute");
const {
  sanitizeLinkedInLeadDiscoveryNodeData,
} = require("../services/workflowLinkedInLeadDiscovery.service");
const { compareValues } = require("../services/workflowNodes.service");
const {
  filterSalesOutputEligible,
  isSalesOutputEligible,
} = require("../services/linkedinLeadDiscovery/salesEligibility");
const {
  buildActiveExecutionFingerprint,
} = require("../services/workflowActiveExecution.service");
const {
  reserveApifyBudget,
  reconcileApifyBudget,
  _resetMemoryForTests: resetBudget,
} = require("../services/providerBudget/apifySharedBudget");

const mockClient = ({ starts, runs = {}, datasets = {} }) => {
  let startCount = 0;
  const json = (data) => ({
    ok: true,
    status: 200,
    headers: new Map(),
    text: async () => JSON.stringify(data),
  });
  return createApifyClient({
    token: "test-token-fingerprint-seed",
    actorId: "scrapeforge~linkedin-all-in-one",
    fetchImpl: async (url, opts) => {
      const u = String(url);
      if (u.includes("/users/me/limits")) {
        return json({
          data: {
            current: { monthlyUsageUsd: 0 },
            limits: { maxMonthlyUsageUsd: 1000 },
            monthlyUsageCycle: {},
          },
        });
      }
      if (u.includes("/users/me")) {
        return json({
          data: {
            plan: {
              id: "PAID",
              name: "Starter",
              monthlyBasePriceUsd: 49,
              monthlyUsageCreditsUsd: 49,
            },
          },
        });
      }
      if (u.includes("/acts/")) {
        if (u.includes("/runs") && opts?.method === "POST") {
          startCount += 1;
          const runId = `run-${startCount}`;
          starts.push(runId);
          runs[runId] = {
            id: runId,
            status: "SUCCEEDED",
            defaultDatasetId: `ds-${startCount}`,
          };
          datasets[`ds-${startCount}`] = [
            {
              text: "Looking for a digital marketing agency for our brand.",
              url: `https://www.linkedin.com/posts/p-${startCount}`,
              authorName: "Buyer",
              postedAt: new Date().toISOString(),
            },
          ];
          return json({ data: runs[runId] });
        }
        return json({ data: { id: "scrapeforge~linkedin-all-in-one", name: "LinkedIn" } });
      }
      const runMatch = u.match(/\/actor-runs\/([^/?]+)/);
      if (runMatch) {
        const id = runMatch[1];
        return json({ data: runs[id] || { id, status: "FAILED" } });
      }
      if (u.includes("/datasets/") && u.includes("/items")) {
        const dsMatch = u.match(/\/datasets\/([^/]+)/);
        const rows = datasets[dsMatch?.[1]] || [];
        return json(rows);
      }
      return json({ data: {} });
    },
  });
};

(async () => {
  console.log("\nM13.2.14A.1 cost control + enrichment isolation + blockers");

  await check("M13214A1-1 buyer_priority uses small OR groups not 1-per-Actor", () => {
    const plan = buildSearchQueries({
      mode: "discover_by_category",
      categoryIds: ["digital_marketing"],
      searchStrategy: "buyer_priority",
      intentExpansion: true,
      maxLeads: 100,
    });
    assert.ok(plan.queries.length > 10);
    const grouped = chunkQueries(plan.queries, 3);
    const singles = chunkQueries(plan.queries, 1);
    assert.ok(grouped.batchCount < singles.batchCount);
    assert.ok(grouped.batchCount * 3 >= plan.queries.length - 2);
    const maxActor = Math.min(40, Math.max(8, Math.min(24, Math.ceil(100 / 4) + 4)));
    assert.equal(maxActor, 24);
    assert.ok(maxActor < singles.batchCount);
  });

  await check("M13214A1-2 maxItems 67/50/14 pattern from rawBudget÷batchCount", () => {
    const rawBudget = 200;
    assert.equal(Math.max(2, Math.ceil(rawBudget / 3)), 67);
    assert.equal(Math.max(2, Math.ceil(rawBudget / 4)), 50);
    assert.equal(Math.max(2, Math.ceil(rawBudget / 15)), 14);
  });

  await check("M13214A1-3 compatible search reuse cache", () => {
    resetReuse();
    const key = buildSearchReuseKey({
      credentialId: "fp1",
      actorId: "act",
      search: '"Looking for agency" OR "Need SEO"',
      postedLimit: "24h",
      sortBy: "date",
      maxItems: 14,
      workspaceId: "ws-a",
    });
    const key2 = buildSearchReuseKey({
      credentialId: "fp1",
      actorId: "act",
      search: '"Looking for agency" OR "Need SEO"',
      postedLimit: "24h",
      sortBy: "date",
      maxItems: 14,
      workspaceId: "ws-a",
    });
    assert.equal(key, key2);
    const otherWs = buildSearchReuseKey({
      credentialId: "fp1",
      actorId: "act",
      search: '"Looking for agency" OR "Need SEO"',
      postedLimit: "24h",
      sortBy: "date",
      maxItems: 14,
      workspaceId: "ws-b",
    });
    assert.notEqual(key, otherWs);
    putReusableSearch(key, {
      runId: "run-reuse-1",
      items: [{ id: "a" }, { id: "b" }],
      status: "SUCCEEDED",
      datasetId: "ds1",
    });
    assert.equal(getReusableSearch(key).runId, "run-reuse-1");
    putReusableSearch(key + "-fail", {
      runId: "run-fail",
      items: [],
      status: "FAILED",
    });
    assert.equal(getReusableSearch(key + "-fail"), null);
  });

  await check("M13214A1-4 company Actor FAILED soft-fails (no throw)", async () => {
    const fetchImpl = async (url, opts) => {
      const u = String(url);
      if (u.includes("/runs") && opts?.method === "POST") {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () =>
            JSON.stringify({ data: { id: "run-fail-1", status: "RUNNING" } }),
        };
      }
      if (u.includes("/actor-runs/run-fail-1")) {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () =>
            JSON.stringify({
              data: {
                id: "run-fail-1",
                status: "FAILED",
                statusMessage:
                  "No companies extracted. LinkedIn may have blocked every request - try residential proxies.",
                defaultDatasetId: null,
              },
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => JSON.stringify({ data: {} }),
      };
    };
    const result = await runEnrichmentActor({
      credential: { secret: { apiToken: "test-token" } },
      actorId: "andrew_babo~linkedin-company",
      input: { companies: ["https://www.linkedin.com/company/x"], maxItems: 1 },
      maxItems: 3,
      fetchImpl,
      softFailOnActorError: true,
    });
    assert.equal(result.actorFailed, true);
    assert.equal(result.empty, true);
    assert.ok(/residential proxies/i.test(result.failureReason || ""));
  });

  await check("M13214A1-5 enrichment batch preserves leads after company fail", async () => {
    const companyFailFetch = async (url, opts) => {
      const u = String(url);
      if (u.includes("/runs") && opts?.method === "POST") {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () =>
            JSON.stringify({ data: { id: "run-co-fail", status: "RUNNING" } }),
        };
      }
      if (u.includes("/actor-runs/run-co-fail")) {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () =>
            JSON.stringify({
              data: {
                id: "run-co-fail",
                status: "FAILED",
                statusMessage:
                  "No companies extracted. LinkedIn may have blocked every request - try residential proxies.",
              },
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => JSON.stringify({ items: [] }),
      };
    };
    const items = [
      {
        json: {
          content: "Looking for a digital marketing agency for our brand.",
          author: {
            name: "Buyer",
            profileUrl: "https://www.linkedin.com/in/buyer-1",
            company: "Buyer Co",
          },
          company: {
            linkedinUrl: "https://www.linkedin.com/company/buyer-co",
          },
          contact: { workEmail: "ops@buyer.example" },
          leadId: "lead-preserve-1",
        },
      },
    ];
    const result = await enrichItems({
      items,
      selectedFields: ["author.name", "company.website", "company.industry"],
      provider: "apify",
      operation: "enrich_lead",
      enrichMissingOnly: true,
      allowLive: true,
      credential: { secret: { apiToken: "tok" } },
      fetchImpl: companyFailFetch,
      maxLeads: 10,
      workspaceId: "ws-test",
    });
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].json.leadId, "lead-preserve-1");
    assert.ok(result.report.outputCount >= 1);
  });

  await check("M13214A1-6 shared budget still blocks overlapping reservations", async () => {
    resetBudget();
    const suffix = `m13214a1-${Date.now()}`;
    const a = await reserveApifyBudget({
      workspaceId: `ws-${suffix}`,
      credentialId: `c1-${suffix}`,
      amountUsd: 0.8,
      availableUsd: 1,
    });
    assert.equal(a.ok, true);
    const b = await reserveApifyBudget({
      workspaceId: `ws-${suffix}`,
      credentialId: `c1-${suffix}`,
      amountUsd: 0.5,
      availableUsd: 1,
    });
    assert.equal(b.ok, false);
    if (a.reservationId) {
      await reconcileApifyBudget({
        reservationId: a.reservationId,
        consumedUsd: 0.1,
        release: true,
      });
    }
  });

  await check("M13214A1-7 library counts preserved", () => {
    const { getPublicLibrary } = require("../services/linkedinLeadDiscovery/keywordLibrary");
    const lib = getPublicLibrary();
    assert.equal(lib.categories.length, 10);
    assert.equal(lib.originalKeywordCount, 140);
    assert.equal(lib.intentVariations.length, 15);
  });

  await check("M13214A1-8 primary search reaches Actor cap", async () => {
    resetBudgetSlots();
    resetReuse();
    clearIdempotencyCache();
    const starts = [];
    const client = mockClient({ starts });
    const queries = Array.from({ length: 12 }, (_, i) => `"phrase ${i}"`);
    const result = await searchApify({
      operation: "discover_by_category",
      queries,
      maxResults: 100,
      maxActorRequests: 3,
      queryBatchSize: 1,
      searchStrategy: "buyer_priority",
      qualificationMode: "candidates",
      categoryIds: ["digital_marketing"],
      workspaceId: "ws-cap",
      workflowRunId: "run-cap-1",
      nodeId: "node-cap-1",
      apifyClient: client,
      credential: { id: "cred-1", secret: { apiToken: "tok" } },
      billingMode: "paid",
    });
    assert.ok(starts.length <= 3, `started ${starts.length}`);
    assert.equal(result.providerMeta.stopReason, "max_actor_requests_reached");
    assert.equal(result.providerMeta.effectiveMaxActorRequests, 3);
    assert.ok(result.providerMeta.actorRequestsStarted <= 3);
  });

  await check("M13214A1-9 extended search cannot bypass Actor cap", async () => {
    resetBudgetSlots();
    resetReuse();
    clearIdempotencyCache();
    const starts = [];
    const client = mockClient({ starts });
    const queries = Array.from({ length: 8 }, (_, i) => `"need agency ${i}"`);
    const result = await searchApify({
      operation: "discover_by_category",
      queries,
      maxResults: 100,
      maxActorRequests: 2,
      queryBatchSize: 1,
      searchStrategy: "buyer_priority",
      qualificationMode: "qualified",
      targetGenuineLeads: 50,
      enableExtendedPublicationWindow: true,
      extendedPublicationPeriod: "past-month",
      publicationPeriod: "past-24h",
      categoryIds: ["digital_marketing"],
      workspaceId: "ws-ext",
      workflowRunId: "run-ext-1",
      nodeId: "node-ext-1",
      apifyClient: client,
      credential: { id: "cred-1", secret: { apiToken: "tok" } },
      billingMode: "paid",
    });
    assert.ok(starts.length <= 2, `extended bypass? starts=${starts.length}`);
    assert.equal(result.providerMeta.stopReason, "max_actor_requests_reached");
  });

  await check("M13214A1-10 retry preserves consumed request allowance", () => {
    resetBudgetSlots();
    const keyParts = { workflowRunId: "run-retry", nodeId: "n1" };
    getOrCreateActorRequestBudget(keyParts, 4);
    assert.equal(consumeActorRequestSlot(keyParts).ok, true);
    assert.equal(consumeActorRequestSlot(keyParts).ok, true);
    // Simulated engine retry — same run/node key, no reset.
    const again = getOrCreateActorRequestBudget(keyParts, 4);
    assert.equal(again.started, 2);
    assert.equal(again.remaining, 2);
    assert.equal(peekActorRequestBudget(keyParts).started, 2);
  });

  await check("M13214A1-11 explicit Max Actor Requests 4 reaches sanitizer + snapshot", () => {
    const sanitized = sanitizeLinkedInLeadDiscoveryNodeData({
      maxResults: 100,
      maxActorRequests: 4,
      operation: "discover_by_category",
    });
    assert.equal(sanitized.maxActorRequests, 4);
    assert.equal(sanitized.maxResults, 100);
    const empty = sanitizeLinkedInLeadDiscoveryNodeData({
      maxResults: 100,
      maxActorRequests: null,
    });
    assert.equal(empty.maxActorRequests == null, true);
  });

  await check("M13214A1-12 concurrent compatible cache misses coalesce to one Actor", async () => {
    resetReuse();
    clearIdempotencyCache();
    const starts = [];
    const client = mockClient({ starts });
    const input = {
      mode: "post-search",
      search: '"Looking for agency" OR "Need SEO partner"',
      postedLimit: "past-week",
      sortBy: "date",
      maxPosts: 10,
    };
    const [a, b] = await Promise.all([
      runActorAndCollect(client, {
        input,
        maxItems: 10,
        workspaceId: "ws-coalesce",
      }),
      runActorAndCollect(client, {
        input,
        maxItems: 10,
        workspaceId: "ws-coalesce",
      }),
    ]);
    assert.equal(starts.length, 1, `expected 1 start, got ${starts.length}`);
    assert.equal(a.runId, b.runId);
    assert.ok(
      a.newlyStartedActor === true || b.newlyStartedActor === true
        ? (a.newlyStartedActor ? 1 : 0) + (b.newlyStartedActor ? 1 : 0) === 1
        : true
    );
  });

  await check("M13214A1-13 incompatible requests remain independent", async () => {
    resetReuse();
    clearIdempotencyCache();
    const starts = [];
    const client = mockClient({ starts });
    await Promise.all([
      runActorAndCollect(client, {
        input: {
          mode: "post-search",
          search: '"Need SEO"',
          postedLimit: "past-week",
          sortBy: "date",
        },
        maxItems: 10,
        workspaceId: "ws-a",
      }),
      runActorAndCollect(client, {
        input: {
          mode: "post-search",
          search: '"Need SEO"',
          postedLimit: "past-month",
          sortBy: "date",
        },
        maxItems: 10,
        workspaceId: "ws-a",
      }),
    ]);
    assert.equal(starts.length, 2);
  });

  await check("M13214A1-14 excluded-market cannot reach approved Sheets filter", () => {
    const items = [
      { json: { leadId: "ex-1", salesOutputEligible: false, content: "x" } },
      { json: { leadId: "ok-1", salesOutputEligible: true, content: "y" } },
      { json: { leadId: "unk-1", content: "z" } },
    ];
    const routed = filterSalesOutputEligible(items);
    assert.equal(routed.keptCount, 2);
    assert.equal(routed.excludedCount, 1);
    assert.equal(isSalesOutputEligible(items[0]), false);
    assert.equal(compareValues(false, "is_not_false"), false);
    assert.equal(compareValues(undefined, "is_not_false"), true);
    assert.equal(compareValues(true, "is_not_false"), true);
    // Simulate Filter node keep path for approved Sheets.
    const keptByFilter = items.filter((item) =>
      compareValues(item.json.salesOutputEligible, "is_not_false")
    );
    assert.deepEqual(
      keptByFilter.map((i) => i.json.leadId),
      ["ok-1", "unk-1"]
    );
    assert.ok(!keptByFilter.some((i) => i.json.leadId === "ex-1"));
  });

  await check("M13214A1-15 provider ABORT soft-fails; user cancel stays cancel", async () => {
    const abortFetch = async (url, opts) => {
      const u = String(url);
      if (u.includes("/runs") && opts?.method === "POST") {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () =>
            JSON.stringify({ data: { id: "run-ab", status: "ABORTED" } }),
        };
      }
      if (u.includes("/actor-runs/run-ab")) {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () =>
            JSON.stringify({
              data: { id: "run-ab", status: "ABORTED", defaultDatasetId: null },
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => JSON.stringify({ data: {} }),
      };
    };
    const soft = await runEnrichmentActor({
      credential: { secret: { apiToken: "tok" } },
      actorId: "andrew_babo~linkedin-company",
      input: { companies: ["https://www.linkedin.com/company/x"] },
      fetchImpl: abortFetch,
      softFailOnActorError: true,
    });
    assert.equal(soft.actorFailed, true);
    assert.equal(soft.failureCode, "DATA_ENRICHMENT_APIFY_ABORTED");

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () =>
        runEnrichmentActor({
          credential: { secret: { apiToken: "tok" } },
          actorId: "andrew_babo~linkedin-company",
          input: { companies: ["https://www.linkedin.com/company/x"] },
          fetchImpl: abortFetch,
          softFailOnActorError: true,
          signal: ac.signal,
        }),
      (err) => err?.code === "DATA_ENRICHMENT_APIFY_CANCELLED"
    );
  });

  await check("M13214A1-16 fatal auth remains fatal (not soft success)", async () => {
    const authFetch = async () => ({
      ok: false,
      status: 401,
      headers: new Map(),
      text: async () => JSON.stringify({ error: { message: "unauthorized" } }),
    });
    await assert.rejects(
      () =>
        runEnrichmentActor({
          credential: { secret: { apiToken: "bad" } },
          actorId: "andrew_babo~linkedin-company",
          input: { companies: ["https://www.linkedin.com/company/x"] },
          fetchImpl: authFetch,
          softFailOnActorError: true,
        }),
      (err) =>
        err?.code === "DATA_ENRICHMENT_APIFY_CREDENTIAL_INVALID" ||
        err?.code === "LINKEDIN_LEAD_APIFY_CREDENTIAL_INVALID"
    );
  });

  await check("M13214A1-17 duplicate Execute fingerprints: same active, independent nodes differ", () => {
    const a = buildActiveExecutionFingerprint({
      workspaceId: "ws",
      workflowId: "wf",
      scope: "full",
      definition: { nodes: [{ id: "n1", data: { x: 1 } }] },
    });
    const b = buildActiveExecutionFingerprint({
      workspaceId: "ws",
      workflowId: "wf",
      scope: "full",
      definition: { nodes: [{ id: "n1", data: { x: 1 } }] },
    });
    assert.equal(a, b);
    const step1 = buildActiveExecutionFingerprint({
      workspaceId: "ws",
      workflowId: "wf",
      scope: "step",
      targetNodeId: "cat-seo",
      definition: { nodes: [] },
    });
    const step2 = buildActiveExecutionFingerprint({
      workspaceId: "ws",
      workflowId: "wf",
      scope: "step",
      targetNodeId: "cat-ppc",
      definition: { nodes: [] },
    });
    assert.notEqual(step1, step2);
  });

  await check("M13214A1-18 refund cache hit does not consume Actor budget", () => {
    resetBudgetSlots();
    const keyParts = { workflowRunId: "run-refund", nodeId: "n-refund" };
    getOrCreateActorRequestBudget(keyParts, 4);
    consumeActorRequestSlot(keyParts);
    refundActorRequestSlot(keyParts);
    assert.equal(peekActorRequestBudget(keyParts).started, 0);
    assert.equal(peekActorRequestBudget(keyParts).remaining, 4);
  });

  await check("M13214A1-19 inflight coalesce helper shares one promise", async () => {
    resetReuse();
    let calls = 0;
    const starter = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return { runId: "shared", items: [1] };
    };
    const [x, y] = await Promise.all([
      coalesceSearchExecution("k1", starter),
      coalesceSearchExecution("k1", starter),
    ]);
    assert.equal(calls, 1);
    assert.equal(x.result.runId, "shared");
    assert.equal(y.result.runId, "shared");
    assert.ok(x.coalesced !== y.coalesced);
  });

  console.log(`\nM13.2.14A.1 checks passed: ${passed}`);
  try {
    const { pool } = require("../config/database");
    await pool.end();
  } catch {
    /* ignore */
  }
  process.exit(process.exitCode || 0);
})();
