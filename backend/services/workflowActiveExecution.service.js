/**
 * M13.2.14A.1 — Backend duplicate Execute prevention for equivalent active runs.
 * Uses workflow_runs + row lock on workflows (existing job infrastructure).
 * Does not introduce a second execution queue.
 */

const crypto = require("node:crypto");

const ACTIVE_STATUSES = ["queued", "running", "waiting"];

const stableStringify = (value) => {
  if (value == null) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(",")}}`;
};

/**
 * Fingerprint for equivalent active execution requests.
 * Independent target nodes remain distinct; terminal runs do not block reruns.
 */
const buildActiveExecutionFingerprint = ({
  workspaceId,
  workflowId,
  scope = "full",
  targetNodeId = null,
  nodeIds = null,
  definition = null,
  configIdentity = null,
} = {}) => {
  const payload = {
    workspaceId: String(workspaceId || "").trim(),
    workflowId: String(workflowId || "").trim(),
    scope: String(scope || "full").trim(),
    targetNodeId: targetNodeId ? String(targetNodeId).trim() : null,
    nodeIds: Array.isArray(nodeIds)
      ? [...nodeIds].map((id) => String(id)).sort()
      : null,
    definitionHash: definition
      ? crypto
          .createHash("sha256")
          .update(stableStringify(definition))
          .digest("hex")
          .slice(0, 24)
      : null,
    configIdentity: configIdentity
      ? crypto
          .createHash("sha256")
          .update(stableStringify(configIdentity))
          .digest("hex")
          .slice(0, 16)
      : null,
  };
  return crypto
    .createHash("sha256")
    .update(stableStringify(payload))
    .digest("hex")
    .slice(0, 40);
};

const findActiveRunByFingerprint = async (connection, workflowId, fingerprint) => {
  const fp = String(fingerprint || "").trim();
  if (!fp || !workflowId) return null;
  const [rows] = await connection.execute(
    `SELECT id, status
     FROM workflow_runs
     WHERE workflow_id = ?
       AND status IN ('queued', 'running', 'waiting')
       AND JSON_UNQUOTE(JSON_EXTRACT(input_json, '$.activeExecutionFingerprint')) = ?
     ORDER BY created_at ASC
     LIMIT 1`,
    [workflowId, fp]
  );
  return rows[0] || null;
};

module.exports = {
  ACTIVE_STATUSES,
  buildActiveExecutionFingerprint,
  findActiveRunByFingerprint,
  stableStringify,
};
