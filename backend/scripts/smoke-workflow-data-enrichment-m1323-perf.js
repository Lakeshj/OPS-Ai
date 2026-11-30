/**
 * M13.2.3 — Apify Actor request count before/after batching (offline mocked).
 */
const assert = require("node:assert/strict");
const {
  createApifyLookupSession,
  chunkArray,
} = require("../services/dataEnrichment/apifyBatch");
const { enrichItems } = require("../services/dataEnrichment/execute");
const { clearDurableCache } = require("../services/dataEnrichment/durableCache");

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

const jsonRes = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
});

const makeApifyFetch = (tracker) => {
  return async (url, opts = {}) => {
    const u = String(url);
    const method = String(opts.method || "GET").toUpperCase();
    if (/\/acts\/.*\/runs/.test(u) && method === "POST") {
      tracker.actorStarts += 1;
      const body =
        typeof opts.body === "string" ? JSON.parse(opts.body) : opts.body || {};
      // Apify start wraps actor input; accept either shape.
      const input = body.input || body;
      const urls = input.profileUrls || input.companies || [];
      tracker.urlsInLastStart = Array.isArray(urls) ? urls.length : 0;
      tracker.startedIds.push(`run-${tracker.actorStarts}`);
      return jsonRes(201, {
        data: {
          id: `run-${tracker.actorStarts}`,
          status: "SUCCEEDED",
          defaultDatasetId: `ds-${tracker.actorStarts}`,
        },
      });
    }
    if (/\/actor-runs\//.test(u) && method === "GET") {
      return jsonRes(200, {
        data: {
          id: "run-x",
          status: "SUCCEEDED",
          defaultDatasetId: "ds-x",
        },
      });
    }
    if (/\/datasets\/.*\/items/.test(u)) {
      const count = tracker.urlsInLastStart || 1;
      const items = Array.from({ length: count }, (_, i) => ({
        source: "profile-detail",
        url: `https://www.linkedin.com/in/user-${i}`,
        publicIdentifier: `user-${i}`,
        headline: `Title ${i}`,
        profileId: `p${i}`,
      }));
      return jsonRes(200, { data: { items } });
    }
    return jsonRes(200, { data: {} });
  };
};

(async () => {
  console.log("\nM13.2.3 Enrichment performance (Actor batching)");

  await check("M1323P-1 chunkArray splits correctly", () => {
    assert.deepEqual(chunkArray([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  });

  await check("M1323P-2 10 unique profiles → 1 batched Actor (chunk 10)", async () => {
    await clearDurableCache("ws-batch");
    const tracker = { actorStarts: 0, urlsInLastStart: 0, startedIds: [] };
    const fetchImpl = makeApifyFetch(tracker);
    const urls = Array.from(
      { length: 10 },
      (_, i) => `https://www.linkedin.com/in/user-${i}`
    );
    const session = createApifyLookupSession({
      credential: { id: "c1", secret: { token: "t" }, config: {} },
      workspaceId: "ws-batch",
      cacheTtlMs: 60_000,
      allowLive: true,
      fetchImpl,
      profileChunkSize: 10,
    });
    const before = 10; // legacy: one Actor per unique URL
    const res = await session.prefetchProfiles(urls);
    const after = res.actorRuns;
    assert.equal(after, 1, `expected 1 batched Actor run, got ${after}`);
    assert.equal(tracker.actorStarts, 1);
    assert.ok(before > after);
    console.log(`    Actor runs before=${before} after=${after}`);
  });

  await check("M1323P-3 Duplicate URLs → single lookup via session/cache", async () => {
    const fixture = {
      source: "profile-detail",
      url: "https://www.linkedin.com/in/dupe",
      publicIdentifier: "dupe",
      headline: "CEO",
      profileId: "dup1",
    };
    const session = createApifyLookupSession({
      workspaceId: "ws-dupe",
      cacheTtlMs: 60_000,
      allowLive: false,
    });
    const a = await session.getProfile("https://www.linkedin.com/in/dupe", {
      fixtureProfile: fixture,
    });
    const b = await session.getProfile("https://www.linkedin.com/in/dupe", {
      fixtureProfile: fixture,
    });
    assert.equal(a.headline, "CEO");
    assert.equal(b.headline, "CEO");
    assert.equal(session.stats().actorRuns, 0);
    assert.ok(session.stats().cacheHits >= 1);
  });

  await check("M1323P-4 enrichItems emits progress + preserves records", async () => {
    const progress = [];
    const lead = {
      json: {
        author: {
          name: "A",
          profileUrl: "https://www.linkedin.com/in/a",
        },
        content: "Need SEO Budget ₹5,000",
        sourcePostUrl: "https://www.linkedin.com/posts/a-1",
        sourcePlatform: "linkedin",
      },
    };
    const { items, report } = await enrichItems({
      items: [lead, lead],
      provider: "opsai_native",
      operation: "enrich_lead",
      selectedFields: ["requirement.budget", "matchedCategories"],
      allowLive: false,
      onDiag: (event, payload) => {
        if (event === "progress") progress.push(payload);
      },
    });
    assert.equal(items.length, 2);
    assert.ok(progress.some((p) => p.stage === "enriching"));
    assert.ok(progress.some((p) => p.stage === "completed"));
    assert.ok(report.processed >= 1);
  });

  console.log(`\nM13.2.3 perf: ${passed} checks passed`);
  if (!process.exitCode) console.log("M13.2.3 PERF PASS");
  else console.error("M13.2.3 PERF FAIL");
  // Durable cache may open a MySQL pool handle — force exit after offline smoke.
  process.exit(process.exitCode || 0);
})();
