const os = require("os");
const { v4: uuidv4 } = require("uuid");
const { pool } = require("../config/database");
const { executeRun } = require("./workflowEngine.service");
const {
  reclaimStaleClaimedWaits,
  WAIT_CLAIM_LEASE_MS,
} = require("./workflowWait.service");

const WORKER_ID =
  process.env.WORKFLOW_WORKER_ID ||
  `${os.hostname()}-${process.pid}-${uuidv4().slice(0, 8)}`;
const POLL_MS = Number(process.env.WORKFLOW_WORKER_POLL_MS) || 1500;
const MAX_ATTEMPTS = Number(process.env.WORKFLOW_JOB_MAX_ATTEMPTS) || 3;
const JOB_LOCK_LEASE_MS =
  Number(process.env.WORKFLOW_JOB_LOCK_LEASE_MS) || WAIT_CLAIM_LEASE_MS;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let loopPromise = null;
let stopping = false;

/**
 * Reclaim jobs stuck in locked after a worker crash.
 * Without this, claimed waits with locked jobs hang forever.
 */
const reclaimStaleLockedJobs = async (
  leaseMs = JOB_LOCK_LEASE_MS,
  now = new Date()
) => {
  const cutoff = new Date(now.getTime() - leaseMs);
  const [result] = await pool.execute(
    `UPDATE workflow_jobs
     SET status = 'queued',
         locked_at = NULL,
         locked_by = NULL,
         available_at = LEAST(available_at, CURRENT_TIMESTAMP)
     WHERE status = 'locked'
       AND locked_at IS NOT NULL
       AND locked_at < ?`,
    [cutoff]
  );
  return result.affectedRows || 0;
};

const reclaimStaleWork = async (now = new Date()) => {
  await reclaimStaleLockedJobs(JOB_LOCK_LEASE_MS, now);
  await reclaimStaleClaimedWaits(WAIT_CLAIM_LEASE_MS, now);
  try {
    const {
      reclaimStaleErrorDispatchClaims,
      reconcileMissingErrorDispatches,
      processPendingErrorDispatches,
    } = require("./workflowErrorRouting.service");
    await reclaimStaleErrorDispatchClaims(undefined, now);
    await reconcileMissingErrorDispatches(10);
    await processPendingErrorDispatches(5, WORKER_ID);
  } catch {
    // Non-fatal — next poll retries.
  }
};

const claimNextJob = async () => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [rows] = await connection.execute(
      `SELECT id, run_id, attempts
       FROM workflow_jobs
       WHERE status = 'queued' AND available_at <= CURRENT_TIMESTAMP
       ORDER BY available_at ASC
       LIMIT 1
       FOR UPDATE`
    );

    if (rows.length === 0) {
      await connection.commit();
      return null;
    }

    const job = rows[0];
    await connection.execute(
      `UPDATE workflow_jobs
       SET status = 'locked',
           locked_at = CURRENT_TIMESTAMP,
           locked_by = ?,
           attempts = attempts + 1
       WHERE id = ?`,
      [WORKER_ID, job.id]
    );
    await connection.commit();
    return { ...job, attempts: job.attempts + 1 };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
};

const markJobDone = async (jobId) => {
  await pool.execute(
    `UPDATE workflow_jobs SET status = 'done', locked_at = NULL WHERE id = ?`,
    [jobId]
  );
};

/**
 * Deterministic configuration / validation failures must not burn retries or
 * re-run billable upstream nodes.
 */
const isNonRetryableJobError = (err, message = "") => {
  const code = String(err?.code || "").toUpperCase();
  const text = String(message || err?.message || "");
  if (
    code.startsWith("GOOGLE_SHEETS_") ||
    code === "WORKFLOW_PREFLIGHT_FAILED" ||
    code === "MIGRATION_RUNTIME_BLOCKED" ||
    code === "DATA_ENRICHMENT_OPERATION_UNSUPPORTED" ||
    code === "DATA_ENRICHMENT_PROVIDER_UNKNOWN"
  ) {
    return true;
  }
  if (/matchColumn is required/i.test(text)) return true;
  if (/will not insert a header row/i.test(text)) return true;
  if (/Matching Column is required/i.test(text)) return true;
  if (/WORKFLOW_PREFLIGHT_FAILED/i.test(text)) return true;
  return false;
};

const markJobFailedTerminal = async (job, errorMessage) => {
  await pool.execute(
    `UPDATE workflow_jobs SET status = 'failed', locked_at = NULL WHERE id = ?`,
    [job.id]
  );
  try {
    const {
      markRunFailedAndEnsureDispatch,
    } = require("./workflowErrorRouting.service");
    await markRunFailedAndEnsureDispatch(job.run_id, errorMessage);
  } catch {
    await pool.execute(
      `UPDATE workflow_runs
       SET status = 'failed',
           error = COALESCE(error, ?),
           finished_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status IN ('queued', 'running', 'waiting')`,
      [errorMessage, job.run_id]
    );
  }
};

const markJobFailedOrRetry = async (job, errorMessage, err = null) => {
  // executeRun finalizes the run as failed before rethrowing. Requeuing that
  // job only hits the terminal early-return and used to be mis-acked as success.
  let runStatus = "";
  try {
    const [rows] = await pool.execute(
      `SELECT status FROM workflow_runs WHERE id = ? LIMIT 1`,
      [job.run_id]
    );
    runStatus = String(rows[0]?.status || "");
  } catch {
    runStatus = "";
  }
  const runAlreadyTerminal = ["failed", "succeeded", "cancelled"].includes(
    runStatus
  );

  if (
    runAlreadyTerminal ||
    isNonRetryableJobError(err, errorMessage) ||
    job.attempts >= MAX_ATTEMPTS
  ) {
    if (runStatus === "succeeded" || runStatus === "cancelled") {
      await markJobDone(job.id);
      return { retried: false, terminal: true, runStatus };
    }
    await markJobFailedTerminal(job, errorMessage);
    return { retried: false, terminal: true, runStatus: runStatus || "failed" };
  }

  // Run still queued/running/waiting — allow limited crash-style retry.
  await pool.execute(
    `UPDATE workflow_jobs
     SET status = 'queued',
         locked_at = NULL,
         locked_by = NULL,
         available_at = DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 5 SECOND)
     WHERE id = ?`,
    [job.id]
  );
  return { retried: true, terminal: false, runStatus };
};

const processOnce = async (options = {}) => {
  await reclaimStaleWork(options.now instanceof Date ? options.now : new Date());

  try {
    const {
      reconcileOrphanedChildWaits,
    } = require("./workflowSubworkflow.service");
    await reconcileOrphanedChildWaits(20);
  } catch {
    // Non-fatal — next poll retries.
  }

  const job = await claimNextJob();
  if (!job) return false;

  console.info(`[workflow-worker] claimed job ${job.id} run=${job.run_id}`);
  try {
    const result = await executeRun(job.run_id, {
      jobId: job.id,
      claimToken: `${WORKER_ID}-${job.id}-${job.attempts}`,
      now: options.now,
    });
    if (result?.status === "waiting") {
      if (result.deferred) {
        // Unlock without burning attempt budget on not-due wakes.
        await pool.execute(
          `UPDATE workflow_jobs
           SET status = 'queued',
               locked_at = NULL,
               locked_by = NULL,
               attempts = GREATEST(0, attempts - 1),
               available_at = GREATEST(
                 available_at,
                 DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 1 SECOND)
               )
           WHERE id = ?`,
          [job.id]
        );
      }
      console.info(
        `[workflow-worker] run ${job.run_id} waiting until ${result.resumeAt || "?"}`
      );
      return true;
    }
    if (result?.status === "cancelled") {
      await markJobDone(job.id);
      console.info(`[workflow-worker] run ${job.run_id} cancelled`);
      return true;
    }
    // Terminal failed run returned without throw (e.g. reclaim after prior failure).
    // Never mark the job "done" as success or flip UX to succeeded.
    if (result?.status === "failed") {
      await pool.execute(
        `UPDATE workflow_jobs SET status = 'failed', locked_at = NULL WHERE id = ?`,
        [job.id]
      );
      console.info(
        `[workflow-worker] run ${job.run_id} already failed — job closed without retry`
      );
      return true;
    }
    if (result?.status && result.status !== "succeeded" && result.status !== "succeeded_with_errors") {
      await pool.execute(
        `UPDATE workflow_jobs SET status = 'failed', locked_at = NULL WHERE id = ?`,
        [job.id]
      );
      console.info(
        `[workflow-worker] run ${job.run_id} ended with status=${result.status}`
      );
      return true;
    }
    await markJobDone(job.id);
    console.info(`[workflow-worker] run ${job.run_id} succeeded`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[workflow-worker] run ${job.run_id} failed:`, message);
    await markJobFailedOrRetry(job, message, err);
  }
  return true;
};

const startWorkflowWorker = () => {
  if (loopPromise) return loopPromise;

  stopping = false;
  console.info(
    `[workflow-worker] embedded start id=${WORKER_ID} poll=${POLL_MS}ms`
  );

  loopPromise = (async () => {
    while (!stopping) {
      try {
        const didWork = await processOnce();
        if (!didWork) await sleep(POLL_MS);
      } catch (err) {
        console.error("[workflow-worker] loop error:", err);
        await sleep(POLL_MS);
      }
    }
    loopPromise = null;
    console.info("[workflow-worker] stopped");
  })();

  return loopPromise;
};

const stopWorkflowWorker = () => {
  stopping = true;
};

module.exports = {
  startWorkflowWorker,
  stopWorkflowWorker,
  processOnce,
  claimNextJob,
  markJobDone,
  markJobFailedOrRetry,
  isNonRetryableJobError,
  reclaimStaleLockedJobs,
  reclaimStaleWork,
  JOB_LOCK_LEASE_MS,
  WORKER_ID,
  MAX_ATTEMPTS,
};
