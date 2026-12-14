/**
 * M13.2.14A.3.1 — MySQL JSON-safe persistence + stuck Running step (offline).
 * No billable Actors.
 */
const assert = require("node:assert/strict");
const { v4: uuidv4 } = require("uuid");
const { pool } = require("../config/database");
const {
  stringifyMysqlJson,
  sanitizeMysqlJsonString,
  sanitizeMysqlJsonValue,
  sliceUtf16Safe,
  findMysqlJsonUnsafePaths,
  hasLoneSurrogate,
} = require("../utils/mysqlJsonSafe");
const { compactValue } = require("../utils/workflowDebug");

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

(async () => {
  console.log("\nM13.2.14A.3.1 MySQL JSON-safe persistence");

  await check("M13214A31-1 normal text and valid emoji preserved", () => {
    const src = { text: "Hello 👍 world", nested: [{ note: "ok ✅" }] };
    const out = sanitizeMysqlJsonValue(src);
    assert.equal(out.text, src.text);
    assert.equal(out.nested[0].note, src.nested[0].note);
    assert.equal(JSON.parse(stringifyMysqlJson(src)).text, src.text);
  });

  await check("M13214A31-2 isolated high/low surrogates repaired", () => {
    const high = `lead \uD800 end`;
    const low = `lead \uDC00 end`;
    assert.equal(hasLoneSurrogate(high), true);
    assert.equal(hasLoneSurrogate(low), true);
    const fixedH = sanitizeMysqlJsonString(high);
    const fixedL = sanitizeMysqlJsonString(low);
    assert.equal(hasLoneSurrogate(fixedH), false);
    assert.equal(hasLoneSurrogate(fixedL), false);
    assert.ok(fixedH.includes("\uFFFD"));
    assert.ok(fixedL.includes("\uFFFD"));
  });

  await check("M13214A31-3 truncation does not split emoji pairs", () => {
    const emoji = "👍"; // surrogate pair
    const prefix = "x".repeat(10);
    const s = prefix + emoji + "y";
    // Cut in the middle of the pair (unit index 11 is low surrogate).
    const unsafe = s.slice(0, 11);
    assert.equal(hasLoneSurrogate(unsafe), true);
    const safe = sliceUtf16Safe(s, 11);
    assert.equal(hasLoneSurrogate(safe), false);
    assert.equal(safe, prefix); // pair dropped rather than split
    const compact = compactValue("a".repeat(7999) + emoji + "tail");
    assert.equal(hasLoneSurrogate(compact), false);
  });

  await check("M13214A31-4 nested enrichment-shaped payload sanitizes", () => {
    const payload = {
      items: [
        {
          json: {
            content: `Need agency \uD800`,
            author: { name: "A", headline: "B \uDC00" },
            enrichment: { status: "partial", note: "ok 😀" },
          },
        },
      ],
      report: { enriched: 11, unmatched: 14 },
    };
    const diag = findMysqlJsonUnsafePaths(payload);
    assert.ok(diag.loneSurrogateCount >= 2);
    assert.ok(diag.paths.some((p) => /content/.test(p.path)));
    const safe = sanitizeMysqlJsonValue(payload);
    assert.equal(hasLoneSurrogate(safe.items[0].json.content), false);
    assert.equal(safe.items[0].json.enrichment.note, "ok 😀");
    assert.equal(safe.report.enriched, 11);
  });

  await check("M13214A31-5 MySQL CAST accepts sanitized JSON", async () => {
    const bad = {
      content: `Post body with lone high \uD800 surrogate and emoji 🙌`,
      items: [{ json: { text: "low \uDC00 alone" } }],
    };
    const raw = JSON.stringify(bad);
    let rawFailed = false;
    try {
      await pool.execute("SELECT CAST(? AS JSON) AS j", [raw]);
    } catch (e) {
      rawFailed = /surrogate/i.test(e.message);
    }
    assert.equal(rawFailed, true);
    const [rows] = await pool.execute("SELECT CAST(? AS JSON) AS j", [
      stringifyMysqlJson(bad),
    ]);
    assert.ok(rows[0].j);
    const parsed =
      typeof rows[0].j === "string" ? JSON.parse(rows[0].j) : rows[0].j;
    assert.ok(String(parsed.content).includes("🙌"));
    assert.ok(String(parsed.content).includes("\uFFFD"));
  });

  await check(
    "M13214A31-6 workflow_run_steps output_json persist + failRunning",
    async () => {
      const runId = uuidv4();
      const stepStuck = uuidv4();
      const [wsRows] = await pool.execute(`SELECT id FROM workspaces LIMIT 1`);
      const ws = wsRows[0]?.id || null;
      const [userRows] = await pool.execute(`SELECT id FROM users LIMIT 1`);
      const userId = userRows[0]?.id || null;
      if (!ws || !userId) {
        console.log("    (skip — no workspace/user for FK run insert)");
        return;
      }
      const wfId = uuidv4();
      try {
        await pool.execute(
          `INSERT INTO workflows (id, workspace_id, name, status, definition_json, created_by)
           VALUES (?, ?, 'm13214a31-temp', 'draft', CAST('{}' AS JSON), ?)`,
          [wfId, ws, userId]
        );
      } catch (e) {
        console.log("    (skip — cannot insert temp workflow)", e.message);
        return;
      }
      try {
        await pool.execute(
          `INSERT INTO workflow_runs
            (id, workflow_id, status, input_json, created_by)
           VALUES (?, ?, 'running', CAST('{}' AS JSON), ?)`,
          [runId, wfId, userId]
        );
        await pool.execute(
          `INSERT INTO workflow_run_steps
            (id, run_id, node_id, execution_index, node_type, status, started_at)
           VALUES (?, ?, 'enrich', 0, 'dataEnrichment', 'running', CURRENT_TIMESTAMP)`,
          [stepStuck, runId]
        );
        const payload = {
          items: [
            {
              json: {
                content: `Recovered body \uD800 with 👍`,
              },
            },
          ],
          report: { outputCount: 65, enriched: 11 },
        };
        await pool.execute(
          `UPDATE workflow_run_steps
           SET status = 'succeeded', output_json = ?, finished_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [stringifyMysqlJson(payload), stepStuck]
        );
        const [okRows] = await pool.execute(
          `SELECT status, output_json FROM workflow_run_steps WHERE id = ?`,
          [stepStuck]
        );
        assert.equal(okRows[0].status, "succeeded");
        assert.ok(okRows[0].output_json);

        // Simulate stuck running + failRunningStepsForRun behaviour
        const stuck2 = uuidv4();
        await pool.execute(
          `INSERT INTO workflow_run_steps
            (id, run_id, node_id, execution_index, node_type, status, started_at)
           VALUES (?, ?, 'enrich2', 0, 'dataEnrichment', 'running', CURRENT_TIMESTAMP)`,
          [stuck2, runId]
        );
        await pool.execute(
          `UPDATE workflow_run_steps
           SET status = 'failed',
               error = COALESCE(NULLIF(error, ''), ?),
               finished_at = COALESCE(finished_at, CURRENT_TIMESTAMP)
           WHERE run_id = ? AND status = 'running'`,
          ["Output persistence failed (test)", runId]
        );
        const [failedRows] = await pool.execute(
          `SELECT status, error FROM workflow_run_steps WHERE id = ?`,
          [stuck2]
        );
        assert.equal(failedRows[0].status, "failed");
        assert.match(String(failedRows[0].error || ""), /persistence failed/i);
      } finally {
        await pool.execute(`DELETE FROM workflow_run_steps WHERE run_id = ?`, [
          runId,
        ]);
        await pool.execute(`DELETE FROM workflow_runs WHERE id = ?`, [runId]);
        await pool.execute(`DELETE FROM workflows WHERE id = ?`, [wfId]);
      }
    }
  );

  console.log(`\nM13.2.14A.3.1 checks passed: ${passed}`);
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  process.exitCode = 1;
  try {
    await pool.end();
  } catch {
    /* ignore */
  }
});
