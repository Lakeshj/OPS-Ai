const { v4: uuidv4 } = require("uuid");
const { validateSwitchEdges } = require("../../services/workflowDynamicPorts.service");
const {
  validateScheduleNodeData,
  ensureRecurrenceAnchors,
  getNextScheduleOccurrences,
  formatOccurrenceParts,
  describeScheduleRule,
  mergeOccurrencePreviews,
  normalizeScheduleNodeData,
  resolveTimezone,
} = require("../../utils/scheduleRecurrence");
const { pool } = require("../../config/database");
const AppError = require("../../utils/AppError");
const { assertWorkspaceAccess } = require("../../services/authorization.service");

const ALLOWED_NODE_TYPES = new Set([
  "trigger",
  "schedule",
  "webhook",
  // Part 10A/10B callable entry
  "workflowTrigger",
  "executeWorkflow",
  "ai",
  "bot",
  "http",
  "splitOut",
  "filter",
  "limit",
  "sort",
  "removeDuplicates",
  "aggregate",
  "merge",
  "switch",
  "code",
  "condition",
  "set",
  "document",
  "spreadsheet",
  "email",
  "result",
  "wait",
  "loop",
  "noop",
  "integration",
  // Part 11A — Error Trigger (library remains unavailable until 11B)
  "errorTrigger",
  // Part 12A — internal typed-port test fixtures (runtime disabled)
  "aiModelProviderTest",
  "aiToolProviderTest",
  "aiMemoryProviderTest",
  "aiAgentTest",
  // Part 12B — Agent + model/tool runtime
  "aiAgent",
  "aiChatModel",
  "aiCalculatorTool",
  "aiHttpTool",
  "gscMcpTool",
  "ga4McpTool",
  "mcpDynamicTool",
  "googleAdsMcpTool",
  "metaAdsMcpTool",
  "instagramMcpTool",
  // M8.16.1 — local-only mock social MCP fixture nodes (not a production integration)
  "mockSocialSource",
  "mockSocialMcpTool",
  "respondToWebhook",
  // Part 14D.5 — native Google / SEO / AI Generate / XLSX
  "googleSearchConsole",
  "gscMcp",
  "googleAnalytics",
  "googleAds",
  "metaAds",
  "instagram",
  "facebookPage",
  "linkedinLeadDiscovery",
  "metaLeadDiscovery",
  "xLeadDiscovery",
  "dataEnrichment",
  "gmail",
  "gmailTrigger",
  "googleSheets",
  "aiGenerate",
  "xlsxBuilder",
  // Part 14D.4 — n8n import placeholders (non-runnable)
  "migrationUnsupported",
]);

const parseJson = (value, fallback = null) => {
  if (value == null) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const isWorkflowDeleted = (row) =>
  row?.deleted_at != null && row.deleted_at !== undefined;

const formatWorkflow = (row) => ({
  id: row.id,
  workspaceId: row.workspace_id,
  name: row.name,
  description: row.description,
  definition: parseJson(row.definition_json, { version: 1, nodes: [], edges: [] }),
  status: row.status,
  errorWorkflowId: row.error_workflow_id || null,
  isDeleted: isWorkflowDeleted(row),
  deletedAt: row.deleted_at || null,
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const formatRun = (row) => {
  const deleted = isWorkflowDeleted(row);
  const nameSnapshot = row.workflow_name_snapshot || null;
  const liveName = row.workflow_live_name || null;
  return {
    id: row.id,
    workflowId: row.workflow_id,
    workspaceId: row.workspace_id || null,
    workflowName: deleted
      ? nameSnapshot || liveName || "Deleted workflow"
      : liveName || nameSnapshot || null,
    workflowNameSnapshot: nameSnapshot,
    workflowDeleted: deleted,
    status: row.status,
    input: parseJson(row.input_json, null),
    output: parseJson(row.output_json, null),
    error: row.error,
    waitingNodeId: row.waiting_node_id || null,
    waitingReason: row.waiting_reason || null,
    resumeAt: row.resume_at || null,
    parentRunId: row.parent_run_id || null,
    parentNodeId: row.parent_node_id || null,
    parentExecutionIndex:
      row.parent_execution_index == null
        ? null
        : Number(row.parent_execution_index),
    rootRunId: row.root_run_id || null,
    hasDefinitionSnapshot: row.definition_snapshot_json != null,
    // Historical canvas only — never sent via lineage APIs.
    historicalDefinition: deleted
      ? parseJson(row.definition_snapshot_json, null)
      : undefined,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
};

const formatStep = (row) => ({
  id: row.id,
  runId: row.run_id,
  nodeId: row.node_id,
  executionIndex: row.execution_index ?? 0,
  nodeType: row.node_type,
  status: row.status,
  attempts: row.attempts ?? 0,
  input: parseJson(row.input_json, null),
  output: parseJson(row.output_json, null),
  error: row.error,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  createdAt: row.created_at,
});

const emptyDefinition = () => ({
  version: 1,
  nodes: [],
  edges: [],
});

const validateDefinition = (definition) => {
  if (!definition || typeof definition !== "object") {
    throw new AppError("definition is required", 400, "VALIDATION_ERROR");
  }
  const nodes = Array.isArray(definition.nodes) ? definition.nodes : null;
  const edges = Array.isArray(definition.edges) ? definition.edges : null;
  if (!nodes || !edges) {
    throw new AppError(
      "definition.nodes and definition.edges are required arrays",
      400,
      "VALIDATION_ERROR"
    );
  }
  for (const node of nodes) {
    const type = node.type || node.data?.nodeType;
    if (!ALLOWED_NODE_TYPES.has(type)) {
      throw new AppError(
        `Unsupported node type: ${type}`,
        400,
        "VALIDATION_ERROR"
      );
    }
    if (type === "mcpDynamicTool" && node.data) {
      const {
        sanitizeDynamicMcpNodeData,
      } = require("../../services/mcpDynamicRegistry.service");
      node.data = sanitizeDynamicMcpNodeData(node.data);
    }
    if (type === "googleAdsMcpTool" && node.data) {
      const {
        sanitizeGoogleAdsMcpNodeData,
      } = require("../../services/mcpDynamicRegistry.service");
      node.data = sanitizeGoogleAdsMcpNodeData(node.data);
    }
    if (type === "metaAdsMcpTool" && node.data) {
      const {
        sanitizeMetaAdsMcpNodeData,
      } = require("../../services/mcpDynamicRegistry.service");
      node.data = sanitizeMetaAdsMcpNodeData(node.data);
    }
    if (type === "instagramMcpTool" && node.data) {
      const {
        sanitizeInstagramMcpNodeData,
      } = require("../../services/mcpDynamicRegistry.service");
      node.data = sanitizeInstagramMcpNodeData(node.data);
    }
    if (type === "googleAds" && node.data) {
      const {
        sanitizeGoogleAdsNodeData,
      } = require("../../services/workflowGoogleAds.service");
      node.data = sanitizeGoogleAdsNodeData(node.data);
    }
    if (type === "metaAds" && node.data) {
      const {
        sanitizeMetaAdsNodeData,
      } = require("../../services/workflowMetaAds.service");
      node.data = sanitizeMetaAdsNodeData(node.data);
    }
    if (type === "instagram" && node.data) {
      const {
        sanitizeInstagramNodeData,
      } = require("../../services/workflowInstagram.service");
      node.data = sanitizeInstagramNodeData(node.data);
    }
    if (type === "facebookPage" && node.data) {
      const {
        sanitizeFacebookPageNodeData,
      } = require("../../services/workflowFacebookPage.service");
      node.data = sanitizeFacebookPageNodeData(node.data);
    }
    if (type === "linkedinLeadDiscovery" && node.data) {
      const {
        sanitizeLinkedInLeadDiscoveryNodeData,
      } = require("../../services/workflowLinkedInLeadDiscovery.service");
      node.data = sanitizeLinkedInLeadDiscoveryNodeData(node.data);
    }
    if (type === "metaLeadDiscovery" && node.data) {
      const {
        sanitizeMetaLeadDiscoveryNodeData,
      } = require("../../services/workflowMetaLeadDiscovery.service");
      node.data = sanitizeMetaLeadDiscoveryNodeData(node.data);
    }
    if (type === "xLeadDiscovery" && node.data) {
      const {
        sanitizeXLeadDiscoveryNodeData,
      } = require("../../services/workflowXLeadDiscovery.service");
      node.data = sanitizeXLeadDiscoveryNodeData(node.data);
    }
    if (type === "dataEnrichment" && node.data) {
      const {
        sanitizeDataEnrichmentNodeData,
      } = require("../../services/workflowDataEnrichment.service");
      node.data = sanitizeDataEnrichmentNodeData(node.data);
    }
    if (type === "googleSheets" && node.data) {
      const {
        sanitizeGoogleSheetsNodeData,
      } = require("../../services/workflowGoogleNodes.service");
      node.data = sanitizeGoogleSheetsNodeData(node.data);
    }
  }
  const switchErrors = validateSwitchEdges(definition);
  if (switchErrors.length > 0) {
    throw new AppError(switchErrors[0], 400, "VALIDATION_ERROR");
  }
  const {
    validateDefinitionConnections,
  } = require("../../services/workflowConnection.service");
  const connectionCheck = validateDefinitionConnections(definition);
  if (!connectionCheck.ok) {
    throw new AppError(connectionCheck.errors[0], 400, "VALIDATION_ERROR");
  }
  const { buildGraph } = require("../../services/workflowEngine.service");
  const {
    validateControlledCycles,
  } = require("../../services/workflowLoopGraph.service");
  const cycleCheck = validateControlledCycles(buildGraph(definition));
  if (!cycleCheck.ok) {
    throw new AppError(cycleCheck.errors[0], 400, "VALIDATION_ERROR");
  }
  const {
    validateWebhookRespondDefinition,
  } = require("../../services/workflowWebhookRespond.service");
  const respondCheck = validateWebhookRespondDefinition(definition);
  if (!respondCheck.ok) {
    throw new AppError(respondCheck.message, 400, respondCheck.code);
  }
};

const findScheduleNodesInDefinition = (definition) => {
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  return nodes.filter((n) => (n.type || n.data?.nodeType) === "schedule");
};

const validateSchedulesForActivation = (definition) => {
  const errors = [];
  for (const node of findScheduleNodesInDefinition(definition)) {
    errors.push(...validateScheduleNodeData(node.data, definition));
  }
  if (errors.length > 0) {
    throw new AppError(errors[0], 400, "VALIDATION_ERROR");
  }
};

const findGmailTriggerNodesInDefinition = (definition) => {
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  return nodes.filter((n) => (n.type || n.data?.nodeType) === "gmailTrigger");
};

const validateGmailTriggersForActivation = (definition) => {
  for (const node of findGmailTriggerNodesInDefinition(definition)) {
    if (!String(node.data?.credentialId || "").trim()) {
      throw new AppError(
        "Gmail Trigger requires a Google credential before activation",
        400,
        "VALIDATION_ERROR"
      );
    }
  }
};

const prepareDefinitionForActivation = (definition, activationTime = new Date()) => {
  const nodes = (definition.nodes || []).map((node) => {
    const type = node.type || node.data?.nodeType;
    if (type !== "schedule") return node;
    return {
      ...node,
      data: ensureRecurrenceAnchors(node.data || {}, activationTime),
    };
  });
  return { ...definition, nodes };
};

const listByWorkspace = async (workspaceId, authUser) => {
  await assertWorkspaceAccess(authUser, workspaceId);
  const [rows] = await pool.execute(
    `SELECT * FROM workflows
     WHERE workspace_id = ?
       AND deleted_at IS NULL
     ORDER BY updated_at DESC`,
    [workspaceId]
  );
  return rows.map(formatWorkflow);
};

/**
 * Lightweight picker metadata for Execute Workflow (Part 10B).
 * No definition blobs / credentials — callability computed from definition.
 */
const listCallableTargets = async (
  workspaceId,
  authUser,
  { excludeWorkflowId = null } = {}
) => {
  await assertWorkspaceAccess(authUser, workspaceId);
  const {
    validateCallableWorkflow,
  } = require("../../services/workflowSubworkflow.service");
  const [rows] = await pool.execute(
    `SELECT id, name, status, definition_json, updated_at
     FROM workflows
     WHERE workspace_id = ?
       AND deleted_at IS NULL
     ORDER BY updated_at DESC`,
    [workspaceId]
  );
  return rows.map((row) => {
    const definition = parseJson(row.definition_json, {
      version: 1,
      nodes: [],
      edges: [],
    });
    const callability = validateCallableWorkflow(definition);
    const isSelf =
      excludeWorkflowId != null && String(row.id) === String(excludeWorkflowId);
    return {
      id: row.id,
      name: row.name,
      status: row.status,
      updatedAt: row.updated_at,
      callable: callability.valid && !isSelf,
      isSelf,
      callability: {
        valid: callability.valid,
        errors: callability.errors,
        workflowTriggerNodeId: callability.workflowTriggerNodeId,
        resultNodeId: callability.resultNodeId,
      },
      disabledReason: isSelf
        ? "Workflow cannot call itself."
        : !callability.valid
          ? "Add a Workflow Trigger and one Result node to make this workflow callable."
          : null,
    };
  });
};

/**
 * Lightweight picker metadata for Error Workflow targets (Part 11B).
 * Eligibility = validateErrorWorkflow (exactly one Error Trigger). Result not required.
 */
const listErrorTargets = async (
  workspaceId,
  authUser,
  { excludeWorkflowId = null } = {}
) => {
  await assertWorkspaceAccess(authUser, workspaceId);
  const {
    validateErrorWorkflow,
  } = require("../../services/workflowErrorRouting.service");
  const [rows] = await pool.execute(
    `SELECT id, name, status, definition_json, updated_at
     FROM workflows
     WHERE workspace_id = ?
       AND deleted_at IS NULL
     ORDER BY updated_at DESC`,
    [workspaceId]
  );
  return rows.map((row) => {
    const definition = parseJson(row.definition_json, {
      version: 1,
      nodes: [],
      edges: [],
    });
    const callability = validateErrorWorkflow(definition);
    const isSelf =
      excludeWorkflowId != null && String(row.id) === String(excludeWorkflowId);
    let disabledReason = null;
    if (isSelf) {
      disabledReason = "This workflow cannot handle its own errors.";
    } else if (!callability.valid) {
      disabledReason =
        "Add exactly one Error Trigger to use this workflow for errors.";
    }
    return {
      id: row.id,
      name: row.name,
      status: row.status,
      updatedAt: row.updated_at,
      validErrorWorkflow: callability.valid && !isSelf,
      isSelf,
      validation: {
        valid: callability.valid,
        errors: callability.errors,
        errorTriggerNodeId: callability.errorTriggerNodeId,
      },
      disabledReason,
    };
  });
};

const setErrorWorkflow = async (workflowId, errorWorkflowId, authUser) => {
  const {
    setWorkflowErrorWorkflowId,
  } = require("../../services/workflowErrorRouting.service");
  await setWorkflowErrorWorkflowId(workflowId, errorWorkflowId, authUser);
  return getById(workflowId, authUser);
};

const listAll = async (authUser) => {
  if (authUser.role === "Admin" || authUser.role === "Project Manager") {
    const [rows] = await pool.execute(
      `SELECT * FROM workflows
       WHERE deleted_at IS NULL
       ORDER BY updated_at DESC`
    );
    return rows.map(formatWorkflow);
  }

  const [rows] = await pool.execute(
    `SELECT w.*
     FROM workflows w
     INNER JOIN workspace_users wu
       ON wu.workspace_id = w.workspace_id AND wu.user_id = ?
     WHERE w.deleted_at IS NULL
     ORDER BY w.updated_at DESC`,
    [authUser.userId]
  );
  return rows.map(formatWorkflow);
};

/**
 * @param {{ allowDeleted?: boolean }} [options]
 * Soft-deleted definitions stay for run history FK identity but are hidden
 * from live editor/lists unless allowDeleted is set.
 */
const getById = async (id, authUser, options = {}) => {
  const [rows] = await pool.execute(`SELECT * FROM workflows WHERE id = ?`, [id]);
  if (rows.length === 0) {
    throw new AppError("Workflow not found", 404, "NOT_FOUND");
  }
  await assertWorkspaceAccess(authUser, rows[0].workspace_id);
  if (isWorkflowDeleted(rows[0]) && !options.allowDeleted) {
    throw new AppError("Workflow not found", 404, "NOT_FOUND");
  }
  return formatWorkflow(rows[0]);
};

const create = async ({ name, description, workspaceId, definition }, authUser) => {
  await assertWorkspaceAccess(authUser, workspaceId);
  const def = definition || emptyDefinition();
  validateDefinition(def);

  const id = uuidv4();
  await pool.execute(
    `INSERT INTO workflows
      (id, workspace_id, name, description, definition_json, status, created_by)
     VALUES (?, ?, ?, ?, ?, 'draft', ?)`,
    [
      id,
      workspaceId,
      name,
      description || null,
      JSON.stringify(def),
      authUser.userId,
    ]
  );
  return getById(id, authUser);
};

const update = async (id, payload, authUser) => {
  const existing = await getById(id, authUser);
  const name = payload.name ?? existing.name;
  const description =
    payload.description !== undefined ? payload.description : existing.description;
  const status = payload.status ?? existing.status;
  let definition =
    payload.definition !== undefined ? payload.definition : existing.definition;

  if (payload.definition !== undefined) {
    validateDefinition(definition);
  }

  const activating =
    status === "active" &&
    (existing.status !== "active" || payload.definition !== undefined);
  if (status === "active") {
    const {
      assertMigrationRunnable,
    } = require("../../services/n8nWorkflowImport.service");
    try {
      assertMigrationRunnable(definition);
    } catch (err) {
      const appErr = new AppError(
        err.message,
        err.statusCode || 400,
        err.code || "MIGRATION_RUNTIME_BLOCKED"
      );
      if (err.details) appErr.details = err.details;
      throw appErr;
    }
    validateSchedulesForActivation(definition);
    validateGmailTriggersForActivation(definition);
    if (activating) {
      definition = prepareDefinitionForActivation(definition);
    }
  }

  await pool.execute(
    `UPDATE workflows
     SET name = ?, description = ?, definition_json = ?, status = ?
     WHERE id = ?`,
    [name, description || null, JSON.stringify(definition), status, id]
  );
  const updated = await getById(id, authUser);
  try {
    const {
      registerWorkflow,
      unregisterWorkflow,
    } = require("../../services/workflowScheduler.service");
    const [row] = await pool.execute(
      `SELECT id, status, definition_json FROM workflows WHERE id = ?`,
      [id]
    );
    if (row[0]) {
      if (row[0].status === "active") registerWorkflow(row[0]);
      else unregisterWorkflow(id);
    }
  } catch {
    // scheduler is optional at boot
  }
  return updated;
};

const remove = async (id, authUser) => {
  await getById(id, authUser);

  // Active-run policy (V1): block deletion while queued/running/waiting runs exist.
  // Avoids orphaning in-flight jobs or mid-flight cancel→parent-wake races.
  const [activeRows] = await pool.execute(
    `SELECT id, status FROM workflow_runs
     WHERE workflow_id = ?
       AND status IN ('queued', 'running', 'waiting')
     LIMIT 5`,
    [id]
  );
  if (activeRows.length > 0) {
    throw new AppError(
      `Cannot delete workflow while ${activeRows.length} active run(s) exist (status: ${activeRows
        .map((r) => r.status)
        .join(", ")}). Cancel or wait for them to finish first.`,
      409,
      "WORKFLOW_HAS_ACTIVE_RUNS"
    );
  }

  try {
    const { unregisterWorkflow } = require("../../services/workflowScheduler.service");
    unregisterWorkflow(id);
  } catch {
    // scheduler optional
  }

  // Soft-delete: retain row so workflow_runs FK + historical identity survive.
  // Hard DELETE remains only for workspace teardown / test cleanup (CASCADE).
  const [result] = await pool.execute(
    `UPDATE workflows
     SET deleted_at = CURRENT_TIMESTAMP,
         status = 'archived',
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND deleted_at IS NULL`,
    [id]
  );
  if (result.affectedRows === 0) {
    throw new AppError("Workflow not found", 404, "NOT_FOUND");
  }
  return { success: true };
};

const startRun = async (workflowId, input, authUser, idempotencyKey = null) => {
  const workflow = await getById(workflowId, authUser);

  const {
    assertMigrationRunnable,
  } = require("../../services/n8nWorkflowImport.service");
  try {
    assertMigrationRunnable(workflow.definition || emptyDefinition());
  } catch (err) {
    const appErr = new AppError(
      err.message,
      err.statusCode || 400,
      err.code || "MIGRATION_RUNTIME_BLOCKED"
    );
    if (err.details) appErr.details = err.details;
    throw appErr;
  }

  // M13.2.4B — static preflight before enqueue (prevents billable work on known bad config).
  const {
    assertWorkflowPreflight,
  } = require("../../services/workflowPreflight.service");
  const preflightDefinition = workflow.definition || emptyDefinition();
  const preflightMode =
    input && typeof input === "object" && input.preflightMode
      ? String(input.preflightMode)
      : "full";
  assertWorkflowPreflight(preflightDefinition, {
    mode: preflightMode,
    targetNodeId: input?.targetNodeId || input?.runToNodeId || null,
    nodeIds: Array.isArray(input?.nodeIds) ? input.nodeIds : null,
  });

  // A repeated webhook delivery reuses the original run instead of
  // processing the same payload twice.
  if (idempotencyKey) {
    const [existing] = await pool.execute(
      `SELECT id FROM workflow_runs WHERE workflow_id = ? AND idempotency_key = ?`,
      [workflowId, idempotencyKey]
    );
    if (existing.length > 0) {
      return getRunById(existing[0].id, authUser);
    }
  }

  const runId = uuidv4();
  const jobId = uuidv4();
  const definitionSnapshot = workflow.definition || emptyDefinition();

  // Part 11A: freeze Error Workflow routing target at run start.
  const [liveRows] = await pool.execute(
    `SELECT error_workflow_id FROM workflows WHERE id = ?`,
    [workflowId]
  );
  const errorWorkflowIdSnapshot = liveRows[0]?.error_workflow_id || null;

  const {
    buildActiveExecutionFingerprint,
    findActiveRunByFingerprint,
  } = require("../../services/workflowActiveExecution.service");
  const executionScope =
    input && typeof input === "object" && input.source === "schedule"
      ? "schedule"
      : input?.targetNodeId || input?.runToNodeId
        ? "run-to"
        : Array.isArray(input?.nodeIds) && input.nodeIds.length
          ? "partial-nodes"
          : "full";
  const activeExecutionFingerprint = buildActiveExecutionFingerprint({
    workspaceId: workflow.workspaceId || workflow.workspace_id || "",
    workflowId,
    scope: executionScope,
    targetNodeId: input?.targetNodeId || input?.runToNodeId || null,
    nodeIds: Array.isArray(input?.nodeIds) ? input.nodeIds : null,
    definition: definitionSnapshot,
  });
  const runInput = {
    ...(input && typeof input === "object" ? input : { value: input }),
    activeExecutionFingerprint,
    executionScope,
  };

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    // Serialize equivalent Execute clicks against the same workflow row.
    await connection.execute(`SELECT id FROM workflows WHERE id = ? FOR UPDATE`, [
      workflowId,
    ]);
    const active = await findActiveRunByFingerprint(
      connection,
      workflowId,
      activeExecutionFingerprint
    );
    if (active?.id) {
      await connection.rollback();
      const existingRun = await getRunById(active.id, authUser);
      existingRun.reusedActiveExecution = true;
      return existingRun;
    }
    await connection.execute(
      `INSERT INTO workflow_runs
        (id, workflow_id, workflow_name_snapshot, error_workflow_id_snapshot,
         status, idempotency_key, input_json, definition_snapshot_json, created_by)
       VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
      [
        runId,
        workflowId,
        workflow.name || null,
        errorWorkflowIdSnapshot,
        idempotencyKey,
        JSON.stringify(runInput ?? {}),
        JSON.stringify(definitionSnapshot),
        authUser.userId,
      ]
    );
    await connection.execute(
      `INSERT INTO workflow_jobs (id, run_id, status, available_at)
       VALUES (?, ?, 'queued', CURRENT_TIMESTAMP)`,
      [jobId, runId]
    );
    await connection.commit();
  } catch (err) {
    await connection.rollback();
    // Two identical webhooks can race past the check above; the unique index
    // is the real guard, so fall back to the run that won.
    if (idempotencyKey && err?.code === "ER_DUP_ENTRY") {
      const [existing] = await pool.execute(
        `SELECT id FROM workflow_runs WHERE workflow_id = ? AND idempotency_key = ?`,
        [workflowId, idempotencyKey]
      );
      if (existing.length > 0) return getRunById(existing[0].id, authUser);
    }
    throw err;
  } finally {
    connection.release();
  }

  return getRunById(runId, authUser);
};

const WEBHOOK_RESPOND_TIMEOUT_MS = 30000;

/**
 * Part 13B — webhook delivery.
 * immediate (default): enqueue + 201 run (unchanged).
 * respondNode: bounded sync execute in HTTP process; no worker job.
 */
const startWebhookDelivery = async (workflowId, payload, authUser, idempotencyKey = null) => {
  const workflow = await getById(workflowId, authUser);
  const definition = workflow.definition || emptyDefinition();
  const {
    getWebhookResponseMode,
    validateWebhookRespondDefinition,
    createWebhookResponseChannel,
    RESPOND_ERROR,
  } = require("../../services/workflowWebhookRespond.service");

  const webhookNode = (definition.nodes || []).find(
    (n) => (n.type || n.data?.nodeType) === "webhook"
  );
  const mode = webhookNode
    ? getWebhookResponseMode(webhookNode)
    : "immediate";

  const input =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? { ...payload, source: "webhook" }
      : { source: "webhook", payload };

  if (mode !== "respondNode") {
    const run = await startRun(workflowId, input, authUser, idempotencyKey);
    return { mode: "immediate", run };
  }

  const check = validateWebhookRespondDefinition(definition);
  if (!check.ok) {
    throw new AppError(check.message, 400, check.code);
  }

  if (idempotencyKey) {
    const [existing] = await pool.execute(
      `SELECT id, status FROM workflow_runs WHERE workflow_id = ? AND idempotency_key = ?`,
      [workflowId, idempotencyKey]
    );
    if (existing.length > 0) {
      const run = await getRunById(existing[0].id, authUser);
      return {
        mode: "respond",
        run,
        httpResponse: {
          statusCode: existing[0].status === "succeeded" ? 200 : 500,
          body:
            existing[0].status === "succeeded"
              ? { ok: true, idempotent: true, runId: existing[0].id }
              : { ok: false, error: "Previous webhook delivery failed." },
          headers: { "Content-Type": "application/json" },
          responseType: "json",
        },
      };
    }
  }

  const runId = uuidv4();
  const [liveRows] = await pool.execute(
    `SELECT error_workflow_id FROM workflows WHERE id = ?`,
    [workflowId]
  );
  const errorWorkflowIdSnapshot = liveRows[0]?.error_workflow_id || null;

  await pool.execute(
    `INSERT INTO workflow_runs
      (id, workflow_id, workflow_name_snapshot, error_workflow_id_snapshot,
       status, idempotency_key, input_json, definition_snapshot_json, created_by)
     VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
    [
      runId,
      workflowId,
      workflow.name || null,
      errorWorkflowIdSnapshot,
      idempotencyKey,
      JSON.stringify(input ?? {}),
      JSON.stringify(definition),
      authUser.userId,
    ]
  );

  const channel = createWebhookResponseChannel();
  const { executeRun } = require("../../services/workflowEngine.service");

  try {
    await Promise.race([
      executeRun(runId, {
        webhookResponse: channel,
        rejectDurableWebhook: true,
      }),
      new Promise((_, reject) => {
        setTimeout(() => {
          const err = new Error("Webhook respond mode timed out.");
          err.code = RESPOND_ERROR.TIMEOUT;
          reject(err);
        }, WEBHOOK_RESPOND_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = err?.code || "WEBHOOK_FAILED";
    try {
      await pool.execute(
        `UPDATE workflow_runs
         SET status = 'failed', error = ?, finished_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status NOT IN ('succeeded', 'cancelled')`,
        [message.slice(0, 1900), runId]
      );
    } catch {
      /* ignore */
    }
    const run = await getRunById(runId, authUser);
    return {
      mode: "respond",
      run,
      httpResponse: {
        statusCode: code === RESPOND_ERROR.TIMEOUT ? 504 : 500,
        body: { ok: false, error: "Webhook workflow failed." },
        headers: { "Content-Type": "application/json" },
        responseType: "json",
      },
    };
  }

  const snap = channel.snapshot();
  const run = await getRunById(runId, authUser);
  if (!snap) {
    return {
      mode: "respond",
      run,
      httpResponse: {
        statusCode: 500,
        body: { ok: false, error: "Webhook workflow did not send a response." },
        headers: { "Content-Type": "application/json" },
        responseType: "json",
      },
    };
  }

  return { mode: "respond", run, httpResponse: snap };
};

const getRunById = async (runId, authUser, options = {}) => {
  const [rows] = await pool.execute(
    `SELECT r.*, w.workspace_id, w.name AS workflow_live_name, w.deleted_at,
            w.definition_json AS live_definition_json
     FROM workflow_runs r
     INNER JOIN workflows w ON w.id = r.workflow_id
     WHERE r.id = ?`,
    [runId]
  );
  if (rows.length === 0) {
    throw new AppError("Workflow run not found", 404, "NOT_FOUND");
  }
  await assertWorkspaceAccess(authUser, rows[0].workspace_id);
  if (options.workflowId && rows[0].workflow_id !== options.workflowId) {
    throw new AppError("Run does not belong to this workflow", 404, "NOT_FOUND");
  }
  const run = formatRun(rows[0]);
  // Do NOT ORDER BY with SELECT * — GA4/GSC fan-out steps can store multi-MB
  // JSON and MySQL filesorts the full row into sort_buffer → ER_OUT_OF_SORTMEMORY.
  // Fetch by run_id only; authoritative UI order is applied in JS below.
  const [steps] = await pool.execute(
    `SELECT * FROM workflow_run_steps WHERE run_id = ?`,
    [runId]
  );

  const { sortWorkflowRunSteps } = require("../../utils/runStepDisplay");
  const definitionForOrder =
    parseJson(rows[0].definition_snapshot_json, null) ||
    parseJson(rows[0].live_definition_json, null);

  const { getActiveWaitForRun } = require("../../services/workflowWait.service");
  const activeWait = await getActiveWaitForRun(runId);
  const waitInfo = activeWait
    ? {
        resumeMode: activeWait.resumeMode,
        resumeMechanism: activeWait.resumeMechanism,
        signalledAt: activeWait.signalledAt,
        waitStatus: activeWait.status,
        // Authorized users only — never exposed on public endpoints.
        externalResumeToken:
          activeWait.resumeMode === "external" &&
          activeWait.status === "waiting" &&
          activeWait.externalResumeToken
            ? activeWait.externalResumeToken
            : null,
      }
    : null;

  const [childCountRows] = await pool.execute(
    `SELECT COUNT(*) AS c FROM workflow_runs WHERE parent_run_id = ?`,
    [runId]
  );

  const [dispatchRows] = await pool.execute(
    `SELECT source_run_id, error_run_id, status
     FROM workflow_error_dispatches
     WHERE source_run_id = ? OR error_run_id = ?
     LIMIT 2`,
    [runId, runId]
  );
  let hasErrorDispatch = false;
  let isErrorHandler = false;
  let errorDispatchStatus = null;
  let errorRunId = null;
  for (const d of dispatchRows) {
    if (d.source_run_id === runId) {
      hasErrorDispatch = true;
      errorDispatchStatus = d.status;
      errorRunId = d.error_run_id || null;
    }
    if (d.error_run_id === runId) {
      isErrorHandler = true;
      errorDispatchStatus = d.status;
    }
  }

  return {
    ...run,
    isSubworkflow: Boolean(run.parentRunId),
    childRunCount: Number(childCountRows[0]?.c) || 0,
    hasErrorDispatch,
    isErrorHandler,
    errorDispatchStatus,
    errorRunId,
    steps: sortWorkflowRunSteps(steps.map(formatStep), {
      definition: definitionForOrder,
    }),
    wait: waitInfo,
  };
};

const getRunLineage = async (workflowId, runId, authUser) => {
  // Soft-deleted definitions remain readable via run path (historical view).
  const run = await getRunById(runId, authUser, { workflowId });
  const {
    buildRunLineage,
  } = require("../../services/workflowSubworkflow.service");
  return buildRunLineage(run.id, authUser);
};

const getChildInvocationForStep = async (
  workflowId,
  runId,
  parentNodeId,
  parentExecutionIndex,
  authUser
) => {
  await getRunById(runId, authUser, { workflowId });
  const {
    getChildInvocationSummary,
  } = require("../../services/workflowSubworkflow.service");
  return getChildInvocationSummary(
    runId,
    parentNodeId,
    parentExecutionIndex,
    authUser
  );
};

/**
 * Part 11C — safe Error Workflow routing lineage for a run.
 */
const getErrorRoutingForRun = async (workflowId, runId, authUser) => {
  const run = await getRunById(runId, authUser, { workflowId });
  const {
    buildErrorRoutingSummary,
  } = require("../../services/workflowErrorRouting.service");
  // Load raw row for workspace join fields used by summary builder.
  const [rows] = await pool.execute(
    `SELECT r.*, w.workspace_id, w.name AS workflow_live_name, w.deleted_at
     FROM workflow_runs r
     INNER JOIN workflows w ON w.id = r.workflow_id
     WHERE r.id = ?`,
    [run.id]
  );
  if (!rows.length) {
    throw new AppError("Workflow run not found", 404, "NOT_FOUND");
  }
  return buildErrorRoutingSummary(rows[0], authUser);
};

const listRuns = async (workflowId, authUser) => {
  // Allow listing runs for soft-deleted workflows (historical retention).
  await getById(workflowId, authUser, { allowDeleted: true });
  // Do NOT SELECT r.* with ORDER BY — definition_snapshot_json / input_json /
  // output_json can be multi-MB after GA4/GSC fan-out runs. MySQL filesorts
  // the full selected row into sort_buffer → ER_OUT_OF_SORTMEMORY.
  // List consumers only need metadata; hydrate fat payloads via getRunById.
  const [rows] = await pool.execute(
    `SELECT r.id,
            r.workflow_id,
            r.status,
            r.error,
            r.waiting_node_id,
            r.waiting_reason,
            r.resume_at,
            r.parent_run_id,
            r.parent_node_id,
            r.parent_execution_index,
            r.root_run_id,
            r.workflow_name_snapshot,
            r.started_at,
            r.finished_at,
            r.created_by,
            r.created_at,
            (r.definition_snapshot_json IS NOT NULL) AS has_definition_snapshot,
            w.workspace_id,
            w.name AS workflow_live_name,
            w.deleted_at
     FROM workflow_runs r
     INNER JOIN workflows w ON w.id = r.workflow_id
     WHERE r.workflow_id = ?
     ORDER BY r.created_at DESC
     LIMIT 100`,
    [workflowId]
  );
  const runs = rows.map((row) => {
    const formatted = formatRun({
      ...row,
      // Intentionally omitted from list query (see comment above).
      input_json: null,
      output_json: null,
      definition_snapshot_json: row.has_definition_snapshot ? true : null,
    });
    return {
      ...formatted,
      hasDefinitionSnapshot: Boolean(row.has_definition_snapshot),
      // Never attach historicalDefinition on list — use getRunById for that.
      historicalDefinition: undefined,
    };
  });
  // Lightweight child counts for history badges (same-workspace parent runs).
  if (runs.length === 0) return runs;
  const ids = runs.map((r) => r.id);
  const placeholders = ids.map(() => "?").join(",");
  const [counts] = await pool.execute(
    `SELECT parent_run_id AS parentRunId, COUNT(*) AS childCount
     FROM workflow_runs
     WHERE parent_run_id IN (${placeholders})
     GROUP BY parent_run_id`,
    ids
  );
  const countMap = new Map(
    counts.map((c) => [c.parentRunId, Number(c.childCount) || 0])
  );

  // Part 11C — lightweight Error Workflow badges (one batch query).
  const [dispatchRows] = await pool.execute(
    `SELECT source_run_id, error_run_id, status, outcome_code
     FROM workflow_error_dispatches
     WHERE source_run_id IN (${placeholders})
        OR error_run_id IN (${placeholders})`,
    [...ids, ...ids]
  );
  const asSource = new Map();
  const asHandler = new Map();
  for (const d of dispatchRows) {
    if (d.source_run_id) {
      asSource.set(d.source_run_id, {
        status: d.status,
        outcomeCode: d.outcome_code || null,
        errorRunId: d.error_run_id || null,
      });
    }
    if (d.error_run_id) {
      asHandler.set(d.error_run_id, {
        status: d.status,
        outcomeCode: d.outcome_code || null,
        sourceRunId: d.source_run_id,
      });
    }
  }

  return runs.map((r) => {
    const src = asSource.get(r.id);
    const handler = asHandler.get(r.id);
    return {
      ...r,
      isSubworkflow: Boolean(r.parentRunId),
      childRunCount: countMap.get(r.id) || 0,
      hasErrorDispatch: Boolean(src),
      isErrorHandler: Boolean(handler),
      errorDispatchStatus: src?.status || handler?.status || null,
      errorRunId: src?.errorRunId || null,
    };
  });
};

const {
  executePartial,
  getNodeInputPreview,
  buildExpressionPreviewContext,
  buildGraph,
} = require("../../services/workflowEngine.service");
const { resolveExpression } = require("../../services/workflowNodes.service");
const {
  ExpressionReferenceError,
  REASONS,
} = require("../../services/workflowExpression.service");
const editorSession = require("../../services/workflowEditorSession.service");
const {
  propagateDownstreamDirty,
  markNodesDirty,
} = require("../../services/workflowGraphInvalidation.service");

/**
 * M13.2.9 — Enqueue editor partial work on workflow_jobs (same worker as Execute).
 * Returns promptly with { async:true, run } so proxies cannot 524 mid-Actor.
 * Idempotency-Key / body.idempotencyKey recovers after browser HTTP timeout.
 */
const enqueueEditorPartialRun = async (
  workflowId,
  nodeId,
  body,
  authUser,
  mode
) => {
  const workflow = await getById(workflowId, authUser);
  const definition = body?.definition || workflow.definition;
  const input = body?.input ?? {};
  const userId = authUser.userId;

  const {
    assertMigrationRunnable,
  } = require("../../services/n8nWorkflowImport.service");
  try {
    assertMigrationRunnable(definition || emptyDefinition());
  } catch (err) {
    const appErr = new AppError(
      err.message,
      err.statusCode || 400,
      err.code || "MIGRATION_RUNTIME_BLOCKED"
    );
    if (err.details) appErr.details = err.details;
    throw appErr;
  }

  const {
    assertWorkflowPreflight,
  } = require("../../services/workflowPreflight.service");
  assertWorkflowPreflight(definition || emptyDefinition(), {
    mode: mode === "run-to" ? "run-to" : mode === "upstream" ? "full" : "step",
    targetNodeId: nodeId,
  });

  editorSession.setSessionInput(workflowId, userId, input);
  const session = editorSession.prepareSessionForDefinition(
    workflowId,
    userId,
    definition
  );

  const idempotencyKey = body?.idempotencyKey
    ? String(body.idempotencyKey).slice(0, 190)
    : null;
  if (idempotencyKey) {
    const [existing] = await pool.execute(
      `SELECT id FROM workflow_runs WHERE workflow_id = ? AND idempotency_key = ?`,
      [workflowId, idempotencyKey]
    );
    if (existing.length > 0) {
      const run = await getRunById(existing[0].id, authUser, { workflowId });
      return {
        async: true,
        recovered: true,
        targetNodeId: nodeId,
        mode,
        run,
        session: editorSession.formatSession(session),
      };
    }
  }

  const runId = uuidv4();
  const jobId = uuidv4();
  const {
    buildActiveExecutionFingerprint,
    findActiveRunByFingerprint,
  } = require("../../services/workflowActiveExecution.service");
  const definitionSnapshot = definition || emptyDefinition();
  const activeExecutionFingerprint = buildActiveExecutionFingerprint({
    workspaceId: workflow.workspaceId || workflow.workspace_id || "",
    workflowId,
    scope: mode === "run-to" ? "run-to" : mode === "upstream" ? "upstream" : "step",
    targetNodeId: nodeId,
    definition: definitionSnapshot,
    configIdentity: {
      targetNode:
        (definitionSnapshot.nodes || []).find((n) => n.id === nodeId)?.data ||
        null,
    },
  });
  const runInput = {
    source: "editor_partial",
    mode,
    targetNodeId: nodeId,
    editorInput: input,
    editorSessionSnapshot: {
      nodeResults: session.nodeResults || {},
      dirtyNodes: session.dirtyNodes || {},
    },
    activeExecutionFingerprint,
    executionScope:
      mode === "run-to" ? "run-to" : mode === "upstream" ? "upstream" : "step",
  };

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(`SELECT id FROM workflows WHERE id = ? FOR UPDATE`, [
      workflowId,
    ]);
    const active = await findActiveRunByFingerprint(
      connection,
      workflowId,
      activeExecutionFingerprint
    );
    if (active?.id) {
      await connection.rollback();
      const run = await getRunById(active.id, authUser, { workflowId });
      return {
        async: true,
        recovered: true,
        reusedActiveExecution: true,
        targetNodeId: nodeId,
        mode,
        run,
        session: editorSession.formatSession(session),
      };
    }
    await connection.execute(
      `INSERT INTO workflow_runs
        (id, workflow_id, workflow_name_snapshot, error_workflow_id_snapshot,
         status, idempotency_key, input_json, definition_snapshot_json, created_by)
       VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
      [
        runId,
        workflowId,
        workflow.name || null,
        null,
        idempotencyKey,
        JSON.stringify(runInput),
        JSON.stringify(definitionSnapshot),
        userId,
      ]
    );
    await connection.execute(
      `INSERT INTO workflow_jobs (id, run_id, status, available_at)
       VALUES (?, ?, 'queued', CURRENT_TIMESTAMP)`,
      [jobId, runId]
    );
    await connection.commit();
  } catch (err) {
    await connection.rollback();
    if (idempotencyKey && err?.code === "ER_DUP_ENTRY") {
      const [existing] = await pool.execute(
        `SELECT id FROM workflow_runs WHERE workflow_id = ? AND idempotency_key = ?`,
        [workflowId, idempotencyKey]
      );
      if (existing.length > 0) {
        const run = await getRunById(existing[0].id, authUser, { workflowId });
        return {
          async: true,
          recovered: true,
          targetNodeId: nodeId,
          mode,
          run,
          session: editorSession.formatSession(session),
        };
      }
    }
    throw err;
  } finally {
    connection.release();
  }

  const run = await getRunById(runId, authUser, { workflowId });
  return {
    async: true,
    recovered: false,
    targetNodeId: nodeId,
    mode,
    run,
    session: editorSession.formatSession(session),
  };
};

const executeNodeStep = async (workflowId, nodeId, body, authUser) => {
  // Sync escape hatch for unit tests / local tooling only.
  if (body?.sync === true) {
    const workflow = await getById(workflowId, authUser);
    const definition = body?.definition || workflow.definition;
    const input = body?.input ?? {};
    const userId = authUser.userId;

    editorSession.setSessionInput(workflowId, userId, input);
    const session = editorSession.prepareSessionForDefinition(
      workflowId,
      userId,
      definition
    );

    const partial = await executePartial({
      definition,
      input,
      targetNodeId: nodeId,
      mode: "step",
      session,
      workspaceId: workflow.workspaceId || workflow.workspace_id || null,
      workflowId,
      userId,
    });

    for (const [id, result] of Object.entries(partial.results)) {
      if (!result.cached) {
        editorSession.setNodeResult(workflowId, userId, id, result, definition);
      }
    }

    const graph = buildGraph(definition);
    const updatedSession = editorSession.getSession(workflowId, userId);
    propagateDownstreamDirty(updatedSession, graph, nodeId, "re_executed", {
      stopAtPinned: false,
    });

    return {
      ...partial,
      async: false,
      session: editorSession.formatSession(
        editorSession.getSession(workflowId, userId)
      ),
    };
  }

  return enqueueEditorPartialRun(workflowId, nodeId, body, authUser, "step");
};

const runToNode = async (workflowId, nodeId, body, authUser) => {
  if (body?.sync === true) {
    const workflow = await getById(workflowId, authUser);
    const definition = body?.definition || workflow.definition;
    const input = body?.input ?? {};
    const userId = authUser.userId;

    editorSession.setSessionInput(workflowId, userId, input);
    const session = editorSession.prepareSessionForDefinition(
      workflowId,
      userId,
      definition
    );

    const partial = await executePartial({
      definition,
      input,
      targetNodeId: nodeId,
      mode: "run-to",
      session,
      workspaceId: workflow.workspaceId || workflow.workspace_id || null,
      workflowId,
      userId,
    });

    for (const [id, result] of Object.entries(partial.results)) {
      if (!result.cached) {
        editorSession.setNodeResult(workflowId, userId, id, result, definition);
      }
    }

    const graph = buildGraph(definition);
    const updatedSession = editorSession.getSession(workflowId, userId);
    propagateDownstreamDirty(updatedSession, graph, nodeId, "re_executed", {
      stopAtPinned: false,
    });

    return {
      ...partial,
      async: false,
      session: editorSession.formatSession(
        editorSession.getSession(workflowId, userId)
      ),
    };
  }

  return enqueueEditorPartialRun(workflowId, nodeId, body, authUser, "run-to");
};

const executePrevious = async (workflowId, nodeId, body, authUser) => {
  if (body?.sync !== true) {
    return enqueueEditorPartialRun(
      workflowId,
      nodeId,
      body,
      authUser,
      "upstream"
    );
  }

  const workflow = await getById(workflowId, authUser);
  const definition = body?.definition || workflow.definition;
  const input = body?.input ?? {};
  const userId = authUser.userId;

  editorSession.setSessionInput(workflowId, userId, input);
  const session = editorSession.prepareSessionForDefinition(
    workflowId,
    userId,
    definition
  );

  const partial = await executePartial({
    definition,
    input,
    targetNodeId: nodeId,
    mode: "upstream",
    session,
    workspaceId: workflow.workspaceId || workflow.workspace_id || null,
    workflowId,
    userId,
  });

  for (const [id, result] of Object.entries(partial.results)) {
    if (!result.cached) {
      editorSession.setNodeResult(workflowId, userId, id, result, definition);
    }
  }

  const updatedSession = editorSession.getSession(workflowId, userId);
  markNodesDirty(updatedSession, [nodeId], "upstream_executed");

  return {
    ...partial,
    session: editorSession.formatSession(
      editorSession.getSession(workflowId, userId)
    ),
  };
};

const getNodeInput = async (workflowId, nodeId, authUser, definitionOverride) => {
  await getById(workflowId, authUser);
  const userId = authUser.userId;
  const workflow = await getById(workflowId, authUser);
  const definition = definitionOverride || workflow.definition;
  const session = editorSession.prepareSessionForDefinition(
    workflowId,
    userId,
    definition
  );
  return getNodeInputPreview(definition, session, nodeId, session.input || {});
};

const invalidateEditorSession = async (workflowId, body, authUser) => {
  await getById(workflowId, authUser);
  const workflow = await getById(workflowId, authUser);
  const definition = body?.definition || workflow.definition;
  const userId = authUser.userId;
  return editorSession.invalidateEditorSession(
    workflowId,
    userId,
    definition,
    body?.event
  );
};

const getEditorSession = async (workflowId, authUser) => {
  await getById(workflowId, authUser);
  return editorSession.formatSession(
    editorSession.getSession(workflowId, authUser.userId)
  );
};

/** Seed editor session from a succeeded production run (clears STALE_CACHE). */
const syncEditorSessionFromRun = async (workflowId, runId, authUser) => {
  const workflow = await getById(workflowId, authUser);
  const run = await getRunById(runId, authUser, { workflowId });
  if (run.status !== "succeeded") {
    return {
      session: editorSession.formatSession(
        editorSession.getSession(workflowId, authUser.userId)
      ),
      synced: false,
      reason: `Run status is ${run.status}`,
    };
  }
  const session = editorSession.seedFromRun(
    workflowId,
    authUser.userId,
    workflow.definition,
    run
  );
  return { session, synced: true, runId: run.id };
};

const REASON_TO_PREVIEW_STATUS = {
  [REASONS.TARGET_NOT_EXECUTED]: "UPSTREAM_NOT_EXECUTED",
  [REASONS.TARGET_NOT_IN_PATH]: "BROKEN_REFERENCE",
  [REASONS.PROVENANCE_MISSING]: "BROKEN_REFERENCE",
  [REASONS.PROVENANCE_AMBIGUOUS]: "AMBIGUOUS",
  [REASONS.OCCURRENCE_AMBIGUOUS]: "AMBIGUOUS",
  [REASONS.ITEM_INDEX_OUT_OF_RANGE]: "BROKEN_REFERENCE",
  [REASONS.INVALID_REFERENCE]: "INVALID_EXPRESSION",
};

const previewExpression = async (workflowId, nodeId, body, authUser) => {
  const workflow = await getById(workflowId, authUser);
  const definition = body?.definition || workflow.definition;
  const expression = String(body?.expression ?? "");
  const itemIndex =
    body?.itemIndex != null && Number.isInteger(Number(body.itemIndex))
      ? Number(body.itemIndex)
      : 0;
  const runIndex =
    body?.runIndex != null && Number.isInteger(Number(body.runIndex))
      ? Number(body.runIndex)
      : null;
  const userId = authUser.userId;
  let session = editorSession.prepareSessionForDefinition(
    workflowId,
    userId,
    definition
  );
  const runInput = body?.input ?? session.input ?? {};

  const buildPreviewContext = () =>
    buildExpressionPreviewContext(
      definition,
      session,
      nodeId,
      itemIndex,
      runInput,
      runIndex
    );

  let { context, itemIndex: safeIndex, pinnedNodeIds, staleNodeIds } =
    buildPreviewContext();

  const usesPinned = [...pinnedNodeIds].some((id) =>
    expression.includes(`steps.${id}`)
  );

  const referencedStepIds = [
    ...expression.matchAll(/steps\.([A-Za-z][\w-]*)/g),
  ].map((match) => match[1]);
  let staleReference = referencedStepIds.find(
    (id) => staleNodeIds.includes(id) && !pinnedNodeIds.has(id)
  );

  // Full Execute does not update the editor session. If Preview is blocked on a
  // dirty upstream step but a successful production run has that step, seed the
  // session from the run so Result mapFrom can resolve again.
  //
  // Do NOT heal from an older run after capability/config changes — that was
  // causing AI Preview to show CTR+Ranking while GSC MCP Tools OUTPUT showed
  // the newer CTR-only (or empty) execution.
  if (staleReference) {
    const {
      shouldHealStalePreviewFromRun,
    } = require("../../services/workflowPreviewHeal.util");
    const dirtyMeta = session.dirtyNodes?.[staleReference] || null;
    let healRun = null;
    if (body?.runId) {
      try {
        healRun = await getRunById(String(body.runId), authUser, {
          workflowId,
        });
      } catch {
        healRun = null;
      }
    }
    if (!healRun || healRun.status !== "succeeded") {
      const [latest] = await pool.execute(
        `SELECT id FROM workflow_runs
         WHERE workflow_id = ? AND status = 'succeeded'
         ORDER BY COALESCE(finished_at, created_at) DESC
         LIMIT 1`,
        [workflowId]
      );
      if (latest.length) {
        healRun = await getRunById(latest[0].id, authUser, { workflowId });
      }
    }
    const mayHeal = shouldHealStalePreviewFromRun({ dirtyMeta, healRun });
    if (
      mayHeal &&
      healRun?.status === "succeeded" &&
      Array.isArray(healRun.steps)
    ) {
      const hasReferenced = healRun.steps.some(
        (s) =>
          referencedStepIds.includes(s.nodeId) && s.status === "succeeded"
      );
      if (hasReferenced) {
        editorSession.seedFromRun(workflowId, userId, definition, healRun);
        session = editorSession.prepareSessionForDefinition(
          workflowId,
          userId,
          definition
        );
        ({
          context,
          itemIndex: safeIndex,
          pinnedNodeIds,
          staleNodeIds,
        } = buildPreviewContext());
        staleReference = referencedStepIds.find(
          (id) => staleNodeIds.includes(id) && !pinnedNodeIds.has(id)
        );
      }
    }
  }

  if (staleReference) {
    return {
      status: "STALE_CACHE",
      message:
        "Referenced step has changed. Run it again to preview the current value.",
      targetNodeId: staleReference,
      itemIndex: safeIndex,
      usesPinnedData: usesPinned,
    };
  }

  if (!expression.includes("{{")) {
    // AI system/user prompts may have no {{}} but still receive GSC grounding
    // at runtime — preview the effective prompt so the inspector matches generation.
    const parameterName = body?.parameterName;
    const {
      isAiPromptParameter,
      isAiPromptNodeType,
      resolveEffectiveAiPrompts,
      effectivePromptForParameter,
    } = require("../../services/workflowAiPromptPreview.util");
    const previewNode = (definition?.nodes || []).find((n) => n.id === nodeId);
    if (
      isAiPromptParameter(parameterName) &&
      isAiPromptNodeType(previewNode?.type || previewNode?.data?.nodeType)
    ) {
      try {
        const systemTemplate =
          parameterName === "systemPrompt" ||
          parameterName === "systemInstruction"
            ? expression
            : previewNode?.data?.systemPrompt ||
              previewNode?.data?.systemInstruction ||
              "";
        const userTemplate =
          parameterName === "prompt"
            ? expression
            : previewNode?.data?.prompt || "{{input}}";
        const effective = resolveEffectiveAiPrompts({
          node: previewNode,
          context,
          systemPromptTemplate: systemTemplate,
          userPromptTemplate: userTemplate,
        });
        const value = effectivePromptForParameter(parameterName, effective);
        const isInstructions =
          parameterName === "systemPrompt" ||
          parameterName === "systemInstruction";
        return {
          status: "RESOLVED",
          value,
          itemIndex: safeIndex,
          usesPinnedData: usesPinned,
          gscGrounded: effective.gscGrounded,
          groundingApplied: effective.groundingApplied,
          userInstructions: effective.userInstructions,
          previewKind: isInstructions
            ? "instructions"
            : parameterName === "prompt"
              ? "workflow_input"
              : "expression",
        };
      } catch (err) {
        return {
          status: "INVALID_EXPRESSION",
          message: err instanceof Error ? err.message : "Prompt preview failed",
          itemIndex: safeIndex,
          usesPinnedData: usesPinned,
        };
      }
    }
    return {
      status: "IDLE",
      itemIndex: safeIndex,
      usesPinnedData: usesPinned,
    };
  }

  try {
    const parameterName = body?.parameterName;
    const {
      isAiPromptParameter,
      isAiPromptNodeType,
      resolveEffectiveAiPrompts,
      effectivePromptForParameter,
    } = require("../../services/workflowAiPromptPreview.util");
    const previewNode = (definition?.nodes || []).find((n) => n.id === nodeId);
    if (
      isAiPromptParameter(parameterName) &&
      isAiPromptNodeType(previewNode?.type || previewNode?.data?.nodeType)
    ) {
      const systemTemplate =
        parameterName === "systemPrompt" ||
        parameterName === "systemInstruction"
          ? expression
          : previewNode?.data?.systemPrompt ||
            previewNode?.data?.systemInstruction ||
            "";
      const userTemplate =
        parameterName === "prompt"
          ? expression
          : previewNode?.data?.prompt || "{{input}}";
      const effective = resolveEffectiveAiPrompts({
        node: previewNode,
        context,
        systemPromptTemplate: systemTemplate,
        userPromptTemplate: userTemplate,
      });
      return {
        status: "RESOLVED",
        value: effectivePromptForParameter(parameterName, effective),
        itemIndex: safeIndex,
        usesPinnedData: usesPinned,
        gscGrounded: effective.gscGrounded,
        groundingApplied: effective.groundingApplied,
        userInstructions: effective.userInstructions,
        previewKind:
          parameterName === "systemPrompt" ||
          parameterName === "systemInstruction"
            ? "instructions"
            : parameterName === "prompt"
              ? "workflow_input"
              : "expression",
      };
    }

    const value = resolveExpression(expression, context);
    if (value === "" || value == null) {
      return {
        status: "NO_DATA",
        value,
        itemIndex: safeIndex,
        usesPinnedData: usesPinned,
      };
    }
    return {
      status: "RESOLVED",
      value,
      itemIndex: safeIndex,
      usesPinnedData: usesPinned,
    };
  } catch (err) {
    if (err instanceof ExpressionReferenceError) {
      return {
        status: REASON_TO_PREVIEW_STATUS[err.reason] || "INVALID_EXPRESSION",
        reason: err.reason,
        message: err.message,
        targetNodeId: err.targetNodeId,
        itemIndex: safeIndex,
        usesPinnedData: usesPinned,
      };
    }
    return {
      status: "INVALID_EXPRESSION",
      message: err instanceof Error ? err.message : "Invalid expression",
      itemIndex: safeIndex,
      usesPinnedData: usesPinned,
    };
  }
};

const previewScheduleOccurrences = async (workflowId, body, authUser) => {
  const workflow = await getById(workflowId, authUser);
  const definition = body?.definition || workflow.definition;
  const nodeId = body?.nodeId;
  let data;
  if (body?.scheduleRules) {
    data = normalizeScheduleNodeData({
      scheduleRules: body.scheduleRules,
      timezone: body.timezone,
      cron: body.cron,
    });
  } else {
    const node = (definition?.nodes || []).find((n) => n.id === nodeId);
    if (!node) {
      throw new AppError("Schedule node not found", 404, "NOT_FOUND");
    }
    data = normalizeScheduleNodeData(node.data || {});
  }

  const errors = validateScheduleNodeData(data, definition);
  if (errors.length > 0) {
    throw new AppError(errors[0], 400, "VALIDATION_ERROR");
  }

  const count = Math.min(Number(body?.count) || 5, 10);
  const merged = [];
  const previews = (data.scheduleRules || []).map((rule) => {
    const zone = resolveTimezone(rule, data, definition);
    const ruleCount = rule.triggerInterval === "once" ? 1 : count;
    const occurrences = getNextScheduleOccurrences(rule, {
      count: ruleCount,
      nodeData: data,
      definition,
      anchor: rule.recurrenceAnchor,
    });
    const parts = occurrences.map((dt) => ({
      ...formatOccurrenceParts(dt, zone),
      ruleId: rule.id,
    }));
    merged.push(...parts);
    return {
      ruleId: rule.id,
      timezone: zone,
      description: describeScheduleRule(rule, data, definition),
      occurrences: parts.map((p) => ({
        iso: p.iso,
        label: p.label,
        weekday: p.weekday,
        date: p.date,
        time: p.time,
        timezone: p.timezone,
      })),
    };
  });

  return {
    previews,
    nextRuns: mergeOccurrencePreviews(merged, count),
    count,
  };
};

const cancelRun = async (runId, authUser) => {
  const run = await getRunById(runId, authUser);
  if (!["queued", "running", "waiting"].includes(run.status)) {
    throw new AppError(
      `Cannot cancel a run in status "${run.status}"`,
      400,
      "VALIDATION_ERROR"
    );
  }
  const {
    cancelActiveChildRuns,
    notifyParentOfChildTerminal,
  } = require("../../services/workflowSubworkflow.service");

  // Cancel active child descendants first (V1 lineage propagation).
  await cancelActiveChildRuns(runId);

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      `UPDATE workflow_waits
       SET status = 'cancelled'
       WHERE run_id = ? AND status IN ('waiting', 'claimed')`,
      [runId]
    );
    await connection.execute(
      `UPDATE workflow_jobs
       SET status = 'done', locked_at = NULL, locked_by = NULL
       WHERE run_id = ? AND status IN ('queued', 'locked')`,
      [runId]
    );
    await connection.execute(
      `UPDATE workflow_run_dependencies
       SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP
       WHERE parent_run_id = ? AND status = 'waiting'`,
      [runId]
    );
    await connection.execute(
      `UPDATE workflow_runs
       SET status = 'cancelled',
           finished_at = CURRENT_TIMESTAMP,
           waiting_node_id = NULL,
           waiting_reason = NULL,
           resume_at = NULL
       WHERE id = ? AND status IN ('queued', 'running', 'waiting')`,
      [runId]
    );
    await connection.commit();
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }

  // Direct child cancel must wake a waiting parent.
  if (run.parentRunId) {
    try {
      await notifyParentOfChildTerminal(runId);
    } catch {
      // Parent wake is best-effort; reconcile scanner recovers.
    }
  }

  return getRunById(runId, authUser);
};

/**
 * Authenticated manual resume — signals wait; worker continues same run.
 * Does not execute the workflow inline.
 */
const resumeRun = async (workflowId, runId, authUser) => {
  const workflow = await getById(workflowId, authUser);
  const run = await getRunById(runId, authUser);
  if (run.workflowId !== workflow.id) {
    throw new AppError("Run does not belong to this workflow", 404, "NOT_FOUND");
  }
  if (run.status !== "waiting") {
    throw new AppError(
      `Cannot resume a run in status "${run.status}"`,
      400,
      "VALIDATION_ERROR"
    );
  }

  const { requestWaitResume, WAIT_MODES } = require("../../services/workflowWait.service");
  const result = await requestWaitResume({
    runId,
    mechanism: WAIT_MODES.MANUAL,
    actorUserId: authUser.userId,
  });

  if (!result.ok) {
    if (result.code === "WRONG_MODE") {
      throw new AppError(
        "This wait is not configured for manual resume",
        400,
        "VALIDATION_ERROR"
      );
    }
    if (result.code === "CANCELLED") {
      throw new AppError("Run was cancelled", 400, "VALIDATION_ERROR");
    }
    throw new AppError("Wait cannot be resumed", 400, "VALIDATION_ERROR");
  }

  return {
    accepted: true,
    idempotent: Boolean(result.idempotent),
    runId: result.runId,
    run: await getRunById(runId, authUser),
  };
};

/**
 * Public external resume by opaque token — no auth session.
 * Always returns generic outcomes suitable for anonymous callers.
 */
const resumeByExternalToken = async (rawToken) => {
  const { requestWaitResume, WAIT_MODES } = require("../../services/workflowWait.service");
  if (!rawToken || typeof rawToken !== "string" || rawToken.length > 512) {
    return { status: 404, body: { ok: false, code: "INVALID" } };
  }

  const result = await requestWaitResume({
    mechanism: WAIT_MODES.EXTERNAL,
    token: rawToken,
  });

  if (!result.ok) {
    return { status: 404, body: { ok: false, code: "INVALID" } };
  }

  return {
    status: 202,
    body: {
      ok: true,
      accepted: true,
      idempotent: Boolean(result.idempotent),
    },
  };
};

module.exports = {
  listAll,
  listByWorkspace,
  listCallableTargets,
  listErrorTargets,
  setErrorWorkflow,
  getById,
  create,
  update,
  remove,
  startRun,
  startWebhookDelivery,
  getRunById,
  getRunLineage,
  getChildInvocationForStep,
  getErrorRoutingForRun,
  listRuns,
  cancelRun,
  resumeRun,
  resumeByExternalToken,
  executeNodeStep,
  runToNode,
  executePrevious,
  getNodeInput,
  getEditorSession,
  syncEditorSessionFromRun,
  previewExpression,
  previewScheduleOccurrences,
  invalidateEditorSession,
  emptyDefinition,
  validateDefinition,
  ALLOWED_NODE_TYPES,
};
