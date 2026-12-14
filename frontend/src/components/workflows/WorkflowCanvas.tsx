"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  addEdge,
  reconnectEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type OnSelectionChangeParams,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { toast } from "sonner";
import {
  workflowAlertBadge,
  workflowAlertPanel,
} from "@/modules/workflows/workflowAlertStyles";

import { WorkflowNode } from "./WorkflowNode";
import { WorkflowEdge } from "./WorkflowEdge";
import { WorkflowCanvasProvider } from "./WorkflowCanvasContext";
import { NodeLibrarySidebar } from "./NodeLibrarySidebar";
import { WorkflowCopilotButton } from "./WorkflowCopilotButton";
import { WorkflowCopilotDrawer } from "./WorkflowCopilotDrawer";
import { WorkflowResultsDialog } from "./WorkflowResultsDialog";
import { WorkflowNodeDialog } from "./WorkflowNodeDialog";
import { NodePickerDialog } from "./NodePickerDialog";
import { WorkflowSettingsDialog } from "./WorkflowSettingsDialog";
import { WorkflowImportDialog } from "./WorkflowImportDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  CircleDot,
  Download,
  LayoutGrid,
  MoreHorizontal,
  PanelRight,
  Plus,
  Settings2,
  Undo2,
  Upload,
} from "lucide-react";
import { redactOrchestrationOutput } from "@/modules/workflows/subworkflowUx";
import {
  formatStepOutput as formatStepOutputRaw,
} from "@/modules/workflows/runStepDisplay";
import { nodeFailureDisplay } from "@/modules/workflows/nodeFailureUx";
import type {
  EditorInvalidationEvent,
  WorkflowDefinition,
  WorkflowEditorSession,
  WorkflowErrorRouting,
  WorkflowNodeData,
  WorkflowNodeType,
  WorkflowRun,
  WorkflowStatus,
} from "@/modules/workflows/types";
import {
  getLoopConnectionError,
  validateLoopGraph,
  findLoopRegionForNode,
} from "@/modules/workflows/loopValidation";
import { layoutWorkflowGraph } from "@/modules/workflows/workflowLayout";
import {
  getNodeConfigIssues,
  nodeHasMissingConfig,
} from "@/modules/workflows/nodeValidation";
import { getNodeContract, isTriggerNode } from "@/modules/workflows/nodeRegistry";
import {
  isValidSwitchSourceHandle,
  normalizeDefinitionSwitchNodes,
  normalizeSwitchRules,
  pruneInvalidMergeEdges,
  pruneInvalidSwitchEdges,
  prunePinnedPortOutputs,
  resolveNodeInputPorts,
} from "@/modules/workflows/dynamicPorts";
import {
  applyLibraryNodePreset,
  resolveEngineType,
  type LibraryNode,
} from "@/modules/workflows/nodeLibrary";
import { useWorkflowHistory } from "@/modules/workflows/useWorkflowHistory";
import {
  duplicateSnapshot,
  pasteSnapshot,
  readClipboard,
  serializeSelection,
  writeClipboard,
} from "@/modules/workflows/workflowClipboard";
import { workflowsApi, workflowCredentialsApi } from "@/modules/workflows/api";
import { resolveInitialScheduleTimezone } from "@/modules/workflows/timezoneOptions";
import {
  isAuxiliaryEdge,
  validateTypedConnection,
  enrichPort,
  type PortDataType,
} from "@/modules/workflows/connectionPorts";
import {
  isAiMemoryRuntimeSupported,
  resourceEdgeLabelForDataType,
} from "@/modules/workflows/aiAgentUx";

const UI_ONLY_DATA_KEYS = new Set([
  "label",
  "runStatus",
  "runPreview",
  "cacheDirty",
  "needsNaming",
]);

/** Nodes reachable via main/execution edges from any trigger (excludes disconnected). */
function executionReachableNodeIds(
  definition: WorkflowDefinition | null | undefined
): Set<string> {
  const nodes = definition?.nodes || [];
  const nodeRefs = (definition?.nodes || []).map((n) => ({
    id: n.id,
    type: n.type || n.data?.nodeType || null,
  }));
  const edges = (definition?.edges || []).filter(
    (e) => !isAuxiliaryEdge(e, nodeRefs)
  );
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge?.source || !edge?.target) continue;
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, []);
    outgoing.get(edge.source)!.push(edge.target);
  }
  const reachable = new Set<string>();
  const stack: string[] = [];
  for (const node of nodes) {
    const type = (node.type || node.data?.nodeType) as WorkflowNodeType;
    if (type && isTriggerNode(type)) stack.push(node.id);
  }
  while (stack.length) {
    const id = stack.pop()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    for (const next of outgoing.get(id) || []) stack.push(next);
  }
  return reachable;
}

const AUTOSAVE_MS = 800;

/** Stable snapshot of what gets persisted, ignoring canvas-only flags. */
function persistFingerprint(def: WorkflowDefinition, workflowName: string) {
  const nodes = (def.nodes || []).map((n) => {
    const data = { ...(n.data || {}) } as Record<string, unknown>;
    delete data.cacheDirty;
    delete data.runStatus;
    delete data.runPreview;
    return {
      id: n.id,
      type: n.type,
      position: n.position,
      data,
    };
  });
  const edges = (def.edges || []).map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle ?? null,
    targetHandle: e.targetHandle ?? null,
  }));
  return JSON.stringify({
    name: workflowName.trim(),
    settings: def.settings || {},
    nodes,
    edges,
  });
}

function isExecutionAffectingPatch(patch: WorkflowNodeData): boolean {
  return Object.keys(patch).some((key) => !UI_ONLY_DATA_KEYS.has(key));
}

function credentialIdFromNode(node: Node): string {
  const data = (node.data || {}) as WorkflowNodeData;
  return String(data.credentialId || "").trim();
}

/** Drop Google (etc.) credential rows no longer referenced by any remaining node. */
async function removeOrphanedNodeCredentials(
  removedNodes: Node[],
  remainingNodes: Node[]
) {
  const stillUsed = new Set(
    remainingNodes.map(credentialIdFromNode).filter(Boolean)
  );
  const orphanIds = [
    ...new Set(
      removedNodes
        .map(credentialIdFromNode)
        .filter((id) => id && !stillUsed.has(id))
    ),
  ];
  await Promise.all(
    orphanIds.map((id) =>
      workflowCredentialsApi.remove(id).catch(() => null)
    )
  );
}

type RightPanel = "library" | "copilot" | null;
/** Coexistence: only one large right panel (Node Library XOR Copilot). Results stay a dialog. */

const nodeTypes = {
  trigger: WorkflowNode,
  schedule: WorkflowNode,
  webhook: WorkflowNode,
  workflowTrigger: WorkflowNode,
  errorTrigger: WorkflowNode,
  ai: WorkflowNode,
  bot: WorkflowNode,
  http: WorkflowNode,
  splitOut: WorkflowNode,
  filter: WorkflowNode,
  limit: WorkflowNode,
  sort: WorkflowNode,
  removeDuplicates: WorkflowNode,
  aggregate: WorkflowNode,
  merge: WorkflowNode,
  code: WorkflowNode,
  condition: WorkflowNode,
  switch: WorkflowNode,
  set: WorkflowNode,
  document: WorkflowNode,
  spreadsheet: WorkflowNode,
  email: WorkflowNode,
  result: WorkflowNode,
  wait: WorkflowNode,
  executeWorkflow: WorkflowNode,
  loop: WorkflowNode,
  noop: WorkflowNode,
  integration: WorkflowNode,
  migrationUnsupported: WorkflowNode,
  aiModelProviderTest: WorkflowNode,
  aiToolProviderTest: WorkflowNode,
  aiMemoryProviderTest: WorkflowNode,
  aiAgentTest: WorkflowNode,
  aiAgent: WorkflowNode,
  aiChatModel: WorkflowNode,
  aiCalculatorTool: WorkflowNode,
  aiHttpTool: WorkflowNode,
  gscMcpTool: WorkflowNode,
  ga4McpTool: WorkflowNode,
  mcpDynamicTool: WorkflowNode,
  googleAdsMcpTool: WorkflowNode,
  metaAdsMcpTool: WorkflowNode,
  instagramMcpTool: WorkflowNode,
  respondToWebhook: WorkflowNode,
  googleSearchConsole: WorkflowNode,
  gscMcp: WorkflowNode,
  googleAnalytics: WorkflowNode,
  googleAds: WorkflowNode,
  metaAds: WorkflowNode,
  instagram: WorkflowNode,
  facebookPage: WorkflowNode,
  linkedinLeadDiscovery: WorkflowNode,
  metaLeadDiscovery: WorkflowNode,
  xLeadDiscovery: WorkflowNode,
  dataEnrichment: WorkflowNode,
  gmail: WorkflowNode,
  gmailTrigger: WorkflowNode,
  googleSheets: WorkflowNode,
  aiGenerate: WorkflowNode,
  xlsxBuilder: WorkflowNode,
};

const edgeTypes = {
  workflow: WorkflowEdge,
};

const defaultEdgeOptions = {
  type: "workflow",
  animated: false,
  reconnectable: true,
  style: { stroke: "#7dd3fc", strokeWidth: 2 },
};

const START_TYPES = new Set([
  "trigger",
  "schedule",
  "webhook",
  "workflowTrigger",
  "errorTrigger",
  "gmailTrigger",
]);

type PickerTarget =
  | { kind: "insert"; edgeId: string }
  | { kind: "append"; sourceId: string; sourceHandle?: string | null }
  | {
      kind: "resource";
      targetId: string;
      targetHandle: string;
      dataType: PortDataType;
    };

const isValidWorkflowConnection = (
  connection: Connection,
  nodes: Node[],
  edges: Edge[]
): boolean => {
  if (!connection.source || !connection.target) return false;
  if (connection.source === connection.target) return false;

  const sourceNode = nodes.find((n) => n.id === connection.source);
  const targetNode = nodes.find((n) => n.id === connection.target);
  if (!sourceNode || !targetNode) return false;

  const targetType = String(targetNode.type);
  if (START_TYPES.has(targetType)) return false;

  const duplicate = edges.some(
    (e) =>
      e.source === connection.source &&
      e.target === connection.target &&
      (e.sourceHandle || null) === (connection.sourceHandle || null) &&
      (e.targetHandle || null) === (connection.targetHandle || null)
  );
  if (duplicate) return false;

  const sourceType = String(sourceNode.type);
  if (sourceType === "switch") {
    const sourceData = normalizeSwitchRules(
      (sourceNode.data || {}) as WorkflowNodeData,
      sourceNode.id
    );
    if (
      connection.sourceHandle &&
      !isValidSwitchSourceHandle(
        connection.sourceHandle,
        sourceData,
        sourceNode.id
      )
    ) {
      return false;
    }
    if (!connection.sourceHandle) return false;
  }

  const typed = validateTypedConnection({
    sourceType,
    targetType,
    sourceHandle: connection.sourceHandle,
    targetHandle: connection.targetHandle,
    existingEdges: edges,
    sourceId: connection.source,
    targetId: connection.target,
    targetNodeData: (targetNode.data || {}) as WorkflowNodeData,
    sourceNodeData: (sourceNode.data || {}) as WorkflowNodeData,
  });
  if (!typed.ok) return false;

  if (connection.targetHandle) {
    const ports = resolveNodeInputPorts(
      targetType as import("@/modules/workflows/types").WorkflowNodeType,
      (targetNode.data || {}) as WorkflowNodeData
    );
    const portDef = ports.find((p) => p.id === connection.targetHandle);
    if (portDef?.maxConnections === 1) {
      const portTaken = edges.some(
        (e) =>
          e.target === connection.target &&
          (e.targetHandle || null) === (connection.targetHandle || null)
      );
      if (portTaken) return false;
    }
  }

  if (getLoopConnectionError(connection, nodes, edges)) return false;

  return true;
};

/** Message for toast when connection rejected (Loop-aware). */
const getConnectionRejectMessage = (
  connection: Connection,
  nodes: Node[],
  edges: Edge[]
): string => {
  const loopMsg = getLoopConnectionError(connection, nodes, edges);
  if (loopMsg) return loopMsg;
  const sourceNode = nodes.find((n) => n.id === connection.source);
  const targetNode = nodes.find((n) => n.id === connection.target);
  if (sourceNode && targetNode) {
    const typed = validateTypedConnection({
      sourceType: String(sourceNode.type),
      targetType: String(targetNode.type),
      sourceHandle: connection.sourceHandle,
      targetHandle: connection.targetHandle,
      existingEdges: edges,
      sourceId: connection.source || undefined,
      targetId: connection.target || undefined,
      targetNodeData: (targetNode.data || {}) as WorkflowNodeData,
      sourceNodeData: (sourceNode.data || {}) as WorkflowNodeData,
    });
    if (!typed.ok) return typed.message;
  }
  return "Invalid connection";
};

type Props = {
  name: string;
  onNameChange: (name: string) => void;
  definition: WorkflowDefinition;
  onSave: (
    definition: WorkflowDefinition,
    options?: { quiet?: boolean }
  ) => Promise<void>;
  onRun: (input: Record<string, unknown>) => Promise<void>;
  saving?: boolean;
  running?: boolean;
  latestRun?: WorkflowRun | null;
  onLatestRunChange?: (run: WorkflowRun | null) => void;
  errorRouting?: WorkflowErrorRouting | null;
  workspaceId?: string;
  workflowId?: string;
  workflowStatus?: WorkflowStatus;
  /** Exact ?runId= from URL — do not silently replace with latest. */
  viewRunId?: string | null;
  errorWorkflowId?: string | null;
  onErrorWorkflowChange?: (errorWorkflowId: string | null) => void;
  description?: string | null;
  onSaveWorkflowSettings?: (payload: {
    description: string;
    timezone: string;
    definition: WorkflowDefinition;
  }) => Promise<void>;
  onPublish?: () => Promise<void>;
  onResumeRun?: () => void | Promise<void>;
  resuming?: boolean;
  /** Soft-deleted definition — inspect historical run only. */
  historicalView?: boolean;
};

function formatStepOutput(output: unknown): string {
  if (output != null && typeof output === "object") {
    return formatStepOutputRaw(redactOrchestrationOutput(output));
  }
  return formatStepOutputRaw(output);
}

const defaultDataForType = (
  type: WorkflowNodeType,
  timezone?: string
): WorkflowNodeData => {
  switch (type) {
    case "ai":
      return {
        label: "AI",
        nodeType: "ai",
        contextScope: "item",
        provider: "openai",
        systemPrompt:
          "You are a helpful workflow assistant. Use the provided data to answer the user request. Do not dump the entire dataset unless asked.",
        prompt: "{{input}}",
      };
    case "bot":
      return {
        label: "Bot (@assistant)",
        nodeType: "bot",
        assistantId: "",
        assistantName: "",
        systemPrompt: "",
        prompt: "{{input}}",
      };
    case "http":
      return {
        label: "HTTP Request",
        nodeType: "http",
        method: "GET",
        url: "",
      };
    case "condition":
      return {
        label: "Condition",
        nodeType: "condition",
        left: "{{input}}",
        operator: "contains",
        right: "",
      };
    case "switch":
      return {
        label: "Switch",
        nodeType: "switch",
        routingMode: "firstMatch",
        enableFallback: true,
        rules: [
          {
            left: "{{item}}",
            operator: "equals",
            right: "",
            label: "Rule 1",
          },
        ],
      };
    case "set":
      return {
        label: "Set fields",
        nodeType: "set",
        mappings: [{ key: "text", value: "{{input}}" }],
      };
    case "document":
      return {
        label: "Document",
        nodeType: "document",
        documentId: "",
        documentName: "",
      };
    case "spreadsheet":
      return {
        label: "Spreadsheet File",
        nodeType: "spreadsheet",
        documentId: "",
        documentName: "",
        sheetName: "",
        hasHeader: true,
        rowLimit: 2000,
        available: true,
      };
    case "email":
      return {
        label: "Send email",
        nodeType: "email",
        to: "",
        subject: "Workflow result",
        emailBody: "{{steps.ai-1.text}}",
      };
    case "schedule":
      return {
        label: "Schedule",
        nodeType: "schedule",
        timezone: timezone || "UTC",
        scheduleRules: [
          {
            triggerInterval: "days",
            field: "days",
            daysInterval: 1,
            triggerAtHour: 9,
            triggerAtMinute: 0,
          },
        ],
      };
    case "webhook":
      return {
        label: "Webhook",
        nodeType: "webhook",
        method: "POST",
        responseMode: "immediate",
      };
    case "splitOut":
      return {
        label: "Split Out",
        nodeType: "splitOut",
        fieldName: "",
      };
    case "filter":
      return {
        label: "Filter",
        nodeType: "filter",
        fieldName: "",
        operator: "is_not_empty",
        right: "",
      };
    case "limit":
      return {
        label: "Limit",
        nodeType: "limit",
        maxItems: 10,
        keep: "first",
      };
    case "sort":
      return {
        label: "Sort",
        nodeType: "sort",
        fieldName: "",
        direction: "desc",
      };
    case "removeDuplicates":
      return {
        label: "Remove Duplicates",
        nodeType: "removeDuplicates",
        fieldName: "",
      };
    case "aggregate":
      return {
        label: "Aggregate",
        nodeType: "aggregate",
        operation: "count",
        fieldName: "",
      };
    case "merge":
      return {
        label: "Merge",
        nodeType: "merge",
        mode: "append",
        numberOfInputs: 2,
      };
    case "code":
      return {
        label: "Code",
        nodeType: "code",
        mode: "all",
        timeoutMs: 2000,
        code: "// items = the incoming rows, input = Run input, steps = earlier outputs\nreturn items;",
      };
    case "wait":
      return {
        label: "Wait",
        nodeType: "wait",
        resumeMode: "time",
        waitAmount: 5,
        waitUnit: "minutes",
      };
    case "executeWorkflow":
      return {
        label: "Execute Workflow",
        nodeType: "executeWorkflow",
        workflowId: "",
        workflowName: "",
      };
    case "workflowTrigger":
      return { label: "Workflow Trigger", nodeType: "workflowTrigger" };
    case "errorTrigger":
      return { label: "Error Trigger", nodeType: "errorTrigger" };
    case "aiAgent":
      return {
        label: "Basic AI Agent",
        nodeType: "aiAgent",
        contextScope: "item",
        prompt: "{{item}}",
        systemInstruction: "",
        needsNaming: true,
      };
    case "aiChatModel":
      return {
        label: "Chat Model",
        nodeType: "aiChatModel",
        provider: "openai",
        model: "gpt-4o-mini",
        temperature: 0.4,
        maxTokens: 1200,
      };
    case "aiCalculatorTool":
      return {
        label: "Calculator Tool",
        nodeType: "aiCalculatorTool",
        toolName: "calculator",
        description: "Add, subtract, multiply, or divide two numbers.",
      };
    case "aiHttpTool":
      return {
        label: "HTTP Tool",
        nodeType: "aiHttpTool",
        toolName: "http_tool",
        description: "Call a configured HTTP API.",
        method: "GET",
        url: "",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
        queryParams: [],
        headers: [],
        timeoutMs: 30000,
      };
    case "respondToWebhook":
      return {
        label: "Respond to Webhook",
        nodeType: "respondToWebhook",
        statusCode: 200,
        responseType: "json",
        body: '{"ok":true}',
        responseHeaders: [],
      };
    case "result":
      return { label: "Result", nodeType: "result", mapFrom: "{{input}}" };
    case "noop":
      return { label: "No Operation", nodeType: "noop", available: true };
    case "integration":
      return {
        label: "Integration",
        nodeType: "integration",
        available: false,
      };
    case "googleAds":
      return {
        label: "Google Ads",
        nodeType: "googleAds",
        credentialId: "",
        resource: "report",
        operation: "runReport",
        reportType: "campaign_performance",
        customerId: "",
        loginCustomerId: "",
        dateRange: "last7days",
        returnAll: false,
        limit: 100,
      };
    case "metaAds":
      return {
        label: "Meta Ads",
        nodeType: "metaAds",
        credentialId: "",
        adAccountId: "",
        platformScope: "all",
        resource: "insights",
        operation: "runReport",
        reportType: "campaign_performance",
        dateRange: "last7days",
        customStartDate: "",
        customEndDate: "",
        platformBreakdown: false,
        filters: {},
        returnAll: false,
        limit: 100,
      };
    case "instagram":
      return {
        label: "Instagram",
        nodeType: "instagram",
        credentialId: "",
        resource: "account",
        operation: "get_profile",
        returnAll: false,
        limit: 50,
        mediaId: "",
        mediaType: "",
        insightsPreset: "overview",
        mediaInsightsPreset: "overview",
        metrics: [],
        period: "day",
        breakdown: "age",
        dateRange: "last7days",
        since: "",
        until: "",
        imageUrl: "",
        videoUrl: "",
        mediaUrl: "",
        coverUrl: "",
        caption: "",
        altText: "",
        publishKey: "",
        shareToFeed: true,
        storyMediaType: "IMAGE",
        carouselItems: [],
        commentId: "",
        message: "",
      };
    case "facebookPage":
      return {
        label: "Facebook Page",
        nodeType: "facebookPage",
        credentialId: "",
        resource: "page",
        operation: "get",
        pageId: "",
        postId: "",
        reportType: "page_overview",
        period: "day",
        message: "",
        link: "",
        returnAll: false,
        limit: 25,
        after: "",
      };
    case "dataEnrichment":
      return {
        label: "Data Enrichment",
        nodeType: "dataEnrichment",
        operation: "enrich_lead",
        dataProvider: "opsai_native",
        selectedFields: [],
        inputMap: {
          fullName: "author.name",
          linkedinProfileUrl: "author.profileUrl",
          companyName: "author.company",
          companyWebsite: "company.website",
          companyLinkedInUrl: "company.linkedinUrl",
          workEmail: "contact.workEmail",
          sourcePostUrl: "sourcePostUrl",
          requirementContent: "content",
        },
        enrichMissingOnly: true,
        refreshExisting: false,
        revealPersonalEmails: false,
        revealPhoneNumber: false,
        maxLeads: 25,
        maxExternalLookups: 50,
        cacheTtlHours: 168,
        profileDepth: "basic",
        apifyBillingMode: "free",
        apifyConnectionMode: "",
        apifyInheritFromNodeId: "",
        apolloCredentialId: "",
        hunterCredentialId: "",
        apifyCredentialId: "",
      };
    case "metaLeadDiscovery":
      return {
        label: "Meta Lead Discovery",
        nodeType: "metaLeadDiscovery",
        operation: "discover_by_category",
        dataProvider: "apify",
        metaPlatform: "facebook",
        categoryIds: [],
        customKeywords: [],
        additionalKeywords: [],
        excludeKeywords: [],
        intentExpansion: false,
        sortBy: "recent",
        publicationPeriod: "past-week",
        maxResults: 25,
        postUrl: "",
        apifyBillingMode: "free",
        apifyCredentialId: "",
      };
    case "xLeadDiscovery":
      return {
        label: "X Lead Discovery",
        nodeType: "xLeadDiscovery",
        operation: "discover_by_category",
        dataProvider: "apify",
        categoryIds: [],
        customKeywords: [],
        additionalKeywords: [],
        excludeKeywords: [],
        intentExpansion: false,
        sortBy: "recent",
        publicationPeriod: "past-week",
        maxResults: 25,
        postUrl: "",
        apifyBillingMode: "free",
        apifyCredentialId: "",
      };
    case "linkedinLeadDiscovery":
      return {
        label: "LinkedIn Lead Discovery",
        nodeType: "linkedinLeadDiscovery",
        operation: "discover_by_category",
        dataProvider: "opsai_native",
        categoryIds: [],
        customKeywords: [],
        additionalKeywords: [],
        excludeKeywords: [],
        excludeMatchMode: "phrase",
        intentExpansion: false,
        intentIds: [],
        publicationPeriod: "past-24h",
        sortBy: "recent",
        maxResults: 100,
        leadLimitMode: "total",
        dedupePolicy: "post",
        searchStrategy: "direct",
        qualificationMode: "all",
        geoMode: "global",
        excludedBusinessMarkets: [],
        targetGenuineLeads: null,
        maxActorRequests: null,
        enableExtendedPublicationWindow: false,
        postUrl: "",
        apifyBillingMode: "free",
        apifyCredentialId: "",
        nativeSource: "perigon",
        perigonCredentialId: "",
        nativeFeedUrl: "",
        nativeFeedCredentialId: "",
        nativeDatasetJson: "",
      };
    case "mcpDynamicTool":
      return {
        label: "Dynamic MCP Tool",
        nodeType: "mcpDynamicTool",
        provider: "",
        toolId: "",
        credentialId: "",
        params: {},
      };
    case "googleAdsMcpTool":
      return {
        label: "Google Ads MCP Tools",
        nodeType: "googleAdsMcpTool",
        toolId: "",
        params: {},
      };
    case "metaAdsMcpTool":
      return {
        label: "Meta Ads MCP Tools",
        nodeType: "metaAdsMcpTool",
        toolId: "",
        params: {},
      };
    case "instagramMcpTool":
      return {
        label: "Instagram MCP Tools",
        nodeType: "instagramMcpTool",
        toolId: "",
        params: {},
      };
    case "trigger":
    default:
      return { label: "Manual Trigger", nodeType: "trigger" };
  }
};

const dataFromLibraryNode = (
  node: LibraryNode,
  timezone?: string
): WorkflowNodeData => {
  const engineType = resolveEngineType(node);
  const base = defaultDataForType(engineType, timezone);
  return applyLibraryNodePreset(
    {
      ...base,
      label: node.name,
      nodeType: engineType,
      libraryId: node.id,
      libraryCategory: node.category,
      libraryProvider: node.provider || undefined,
      available: node.available,
      ...(engineType === "aiAgent" ? { needsNaming: true } : {}),
      ...(engineType === "ai" && node.provider
        ? {
            provider:
              node.provider.toLowerCase().includes("gemini")
                ? "gemini"
                : node.provider.toLowerCase().includes("deepseek")
                  ? "deepseek"
                  : node.provider.toLowerCase().includes("openai")
                    ? "openai"
                    : base.provider,
          }
        : {}),
    },
    node
  );
};

const aiTemplateDefinition = (): WorkflowDefinition => ({
  version: 1,
  nodes: [
    {
      id: "trigger-1",
      type: "trigger",
      position: { x: 40, y: 200 },
      data: { label: "Manual Trigger", nodeType: "trigger" },
    },
    {
      id: "ai-1",
      type: "ai",
      position: { x: 300, y: 200 },
      data: defaultDataForType("ai"),
    },
    {
      id: "result-1",
      type: "result",
      position: { x: 560, y: 200 },
      data: {
        label: "Result",
        nodeType: "result",
        mapFrom: "{{steps.ai-1.text}}",
      },
    },
  ],
  edges: [
    { id: "e-trigger-ai", source: "trigger-1", target: "ai-1" },
    { id: "e-ai-result", source: "ai-1", target: "result-1" },
  ],
});

const emailTemplateDefinition = (): WorkflowDefinition => ({
  version: 1,
  nodes: [
    {
      id: "schedule-1",
      type: "schedule",
      position: { x: 20, y: 200 },
      data: defaultDataForType("schedule"),
    },
    {
      id: "ai-1",
      type: "ai",
      position: { x: 280, y: 200 },
      data: defaultDataForType("ai"),
    },
    {
      id: "email-1",
      type: "email",
      position: { x: 540, y: 200 },
      data: {
        ...defaultDataForType("email"),
        emailBody: "{{steps.ai-1.text}}",
      },
    },
    {
      id: "result-1",
      type: "result",
      position: { x: 800, y: 200 },
      data: {
        label: "Result",
        nodeType: "result",
        mapFrom: "{{steps.ai-1.text}}",
      },
    },
  ],
  edges: [
    { id: "e-schedule-ai", source: "schedule-1", target: "ai-1" },
    { id: "e-ai-email", source: "ai-1", target: "email-1" },
    { id: "e-email-result", source: "email-1", target: "result-1" },
  ],
});

const normalizeFlowPosition = (
  position: { x?: number; y?: number } | null | undefined,
  index = 0
): { x: number; y: number } => {
  const x = Number(position?.x);
  const y = Number(position?.y);
  return {
    x: Number.isFinite(x) ? x : 40 + index * 36,
    y: Number.isFinite(y) ? y : 120 + index * 28,
  };
};

const toFlowNodes = (
  definition: WorkflowDefinition,
  latestRun?: WorkflowRun | null,
  workflowExecuting = false
): Node[] => {
  const stepByNode = new Map((latestRun?.steps || []).map((s) => [s.nodeId, s]));
  const runActive =
    workflowExecuting ||
    latestRun?.status === "running" ||
    latestRun?.status === "queued" ||
    latestRun?.status === "waiting";
  const onPath = executionReachableNodeIds(definition);
  return (definition.nodes || []).map((n, index) => {
    const step = stepByNode.get(n.id);
    const stepStatus = step?.status ? String(step.status) : "";
    const preview =
      stepStatus === "failed"
        ? nodeFailureDisplay({ error: step?.error, output: step?.output }).preview
        : step?.output != null
          ? formatStepOutput(step.output)
          : "";
    const rawData = (n.data || {}) as WorkflowNodeData;
    const normalizedData =
      n.type === "switch" ? normalizeSwitchRules(rawData, n.id) : rawData;
    // While executing, only connected path nodes show pending — disconnected
    // nodes must remain unexecuted (M13.2.9).
    const runStatus =
      stepStatus ||
      (runActive && !stepStatus && onPath.has(n.id) ? "pending" : undefined);
    return {
      id: n.id,
      type: n.type,
      position: normalizeFlowPosition(n.position, index),
      data: {
        ...normalizedData,
        label: normalizedData.label || n.type,
        runStatus,
        runPreview: preview ? preview.slice(0, 120) : undefined,
      },
    };
  });
};

const toFlowEdges = (
  definition: WorkflowDefinition,
  edgeMeta?: Record<string, { runStatus?: string }>
): Edge[] =>
  (definition.edges || []).map((e) => {
    const targetNode = (definition.nodes || []).find((n) => n.id === e.target);
    const loopContinue =
      String(targetNode?.type || "") === "loop" &&
      String(e.targetHandle || "") === "continue";
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle || undefined,
      targetHandle: e.targetHandle || undefined,
      type: "workflow",
      className: "group",
      data: {
        ...(edgeMeta?.[e.id] || {}),
        ...(loopContinue ? { loopContinue: true } : {}),
      },
    };
  });

const LLM_TYPES = new Set(["ai", "bot"]);
/** Nodes that produce data a Result node can display directly. */
const LOADER_TYPES = new Set([
  "spreadsheet",
  "document",
  "http",
  "splitOut",
  "filter",
  "limit",
  "sort",
  "removeDuplicates",
  "aggregate",
  "merge",
  "code",
  "set",
]);

const isLlmNode = (n: Node) => LLM_TYPES.has(String(n.type));
const isLoaderNode = (n: Node) => LOADER_TYPES.has(String(n.type));

const autoWireResultMapFrom = (nodes: Node[], edges: Edge[]): Node[] => {
  const llmIds = nodes.filter(isLlmNode).map((n) => n.id);
  const loaderIds = nodes.filter(isLoaderNode).map((n) => n.id);

  return nodes.map((n) => {
    if (n.type !== "result") return n;
    const data = (n.data || {}) as WorkflowNodeData;
    const mapFrom = String(data.mapFrom || "{{input}}");
    const incoming = edges.filter((e) => e.target === n.id).map((e) => e.source);
    const pick = (ids: string[]) =>
      incoming.find((id) => ids.includes(id)) || ids[ids.length - 1];

    const isUnset = mapFrom === "{{input}}" || mapFrom === "{{input.message}}";
    const referenced = /\{\{\s*steps\.([^.}\s]+)/.exec(mapFrom)?.[1];
    const pointsAtLoader = Boolean(referenced && loaderIds.includes(referenced));
    const pointsAtMissingNode = Boolean(
      referenced && !nodes.some((node) => node.id === referenced)
    );

    // An AI/Bot answer always wins over raw loader output.
    if (llmIds.length > 0 && (isUnset || pointsAtLoader || pointsAtMissingNode)) {
      const llmId = pick(llmIds);
      if (llmId) {
        return { ...n, data: { ...data, mapFrom: `{{steps.${llmId}.text}}` } };
      }
    }

    if ((isUnset || pointsAtMissingNode) && loaderIds.length > 0) {
      const loaderId = pick(loaderIds);
      if (loaderId) {
        return { ...n, data: { ...data, mapFrom: `{{steps.${loaderId}.text}}` } };
      }
    }
    return n;
  });
};

/** If an AI/Bot prompt is still generic, inject upstream data + Run input. */
const autoWireAiPrompt = (nodes: Node[], edges: Edge[]): Node[] => {
  const dataNodes = nodes.filter(
    (n) => n.type === "spreadsheet" || n.type === "document"
  );
  if (dataNodes.length === 0) return nodes;

  const isGenericPrompt = (prompt: string) => {
    const p = prompt.trim();
    return (
      !p ||
      p === "{{input}}" ||
      p === "{{input.message}}" ||
      // Placeholder text shipped by an earlier default — replace, never send.
      p.includes("still has no spreadsheet/document block")
    );
  };

  return nodes.map((n) => {
    if (!isLlmNode(n)) return n;
    const data = (n.data || {}) as WorkflowNodeData;
    if (!isGenericPrompt(String(data.prompt || ""))) return n;

    const incoming = new Set(
      edges.filter((e) => e.target === n.id).map((e) => e.source)
    );
    const upstream =
      dataNodes.find((d) => incoming.has(d.id)) ||
      dataNodes[dataNodes.length - 1];
    if (!upstream) return n;

    const kind = upstream.type === "spreadsheet" ? "Spreadsheet" : "Document";
    return {
      ...n,
      data: {
        ...data,
        prompt: `User request (from Run input):\n{{input}}\n\n${kind} data:\n{{steps.${upstream.id}.text}}\n\nAnswer the user request using the ${kind.toLowerCase()} data. Summarize or extract only what was asked — do not return the full sheet unless requested.`,
      },
    };
  });
};

const uniqueEdgeId = (source: string, target: string, handle?: string | null) =>
  `e-${source}-${handle || "default"}-${target}-${Math.random().toString(36).slice(2, 9)}`;

export function WorkflowCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <WorkflowCanvasInner {...props} />
    </ReactFlowProvider>
  );
}

function WorkflowCanvasInner({
  name,
  onNameChange,
  definition,
  onSave,
  onRun,
  saving,
  running,
  latestRun,
  onLatestRunChange,
  errorRouting = null,
  workspaceId,
  workflowId,
  workflowStatus = "draft",
  viewRunId = null,
  errorWorkflowId = null,
  onErrorWorkflowChange,
  description = "",
  onSaveWorkflowSettings,
  onPublish,
  onResumeRun,
  resuming,
  historicalView = false,
}: Props) {
  const { fitView } = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState(
    toFlowNodes(definition, latestRun)
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState(toFlowEdges(definition));
  const [workflowSettings, setWorkflowSettings] = useState(
    () => definition.settings || { timezone: "UTC" }
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const selectedIdRef = useRef<string | null>(null);
  const [runInput, setRunInput] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const hasManualTrigger = useMemo(
    () => nodes.some((n) => n.type === "trigger"),
    [nodes]
  );
  const hasScheduleTrigger = useMemo(
    () => nodes.some((n) => n.type === "schedule"),
    [nodes]
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const [localErrorNodeId, setLocalErrorNodeId] = useState<string | null>(null);
  const [rightPanel, setRightPanel] = useState<RightPanel>(null);
  const copilotButtonRef = useRef<HTMLButtonElement>(null);
  const [copilotFocusToken, setCopilotFocusToken] = useState(0);
  const [nodeDialogOpen, setNodeDialogOpen] = useState(false);
  const [resultsDialogOpen, setResultsDialogOpen] = useState(false);
  const [editorSession, setEditorSession] = useState<WorkflowEditorSession | null>(
    null
  );
  const [executingNode, setExecutingNode] = useState<string | null>(null);
  const [pickerTarget, setPickerTarget] = useState<PickerTarget | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [renameNodeId, setRenameNodeId] = useState<string | null>(null);
  const [renameOpensDialog, setRenameOpensDialog] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const prevRunningRef = useRef(false);
  const lastSavedKey = useRef<string | null>(null);
  const autosaveFailedKey = useRef<string | null>(null);
  const suppressDefinitionReset = useRef(false);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const [autosaveNote, setAutosaveNote] = useState("");
  const history = useWorkflowHistory({ nodes, edges });
  const historyPushedRef = useRef(false);
  /** One Undo snapshot for a burst of inspector/config edits. */
  const configHistoryArmedRef = useRef(false);

  const selectedId = selectedIds.size > 0 ? [...selectedIds][0] : null;

  const openNodeDialog = useCallback(() => {
    setNodeDialogOpen(true);
  }, []);

  const setSelected = useCallback((id: string | null) => {
    selectedIdRef.current = id;
    setSelectedIds(id ? new Set([id]) : new Set());
  }, []);

  const promptNameNode = useCallback(
    (nodeId: string, opts?: { openDialogAfter?: boolean }) => {
      const node = nodes.find((n) => n.id === nodeId);
      setSelected(nodeId);
      setRenameDraft(String(node?.data?.label || "Basic AI Agent"));
      setRenameOpensDialog(Boolean(opts?.openDialogAfter));
      setRenameNodeId(nodeId);
    },
    [nodes, setSelected]
  );

  const commitRename = useCallback(
    (nodeId: string, rawValue?: string) => {
      const val = String(rawValue ?? renameDraft).trim();
      const shouldOpenDialog = renameOpensDialog;
      setNodes((prev) =>
        prev.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                data: {
                  ...n.data,
                  ...(val ? { label: val } : {}),
                  needsNaming: false,
                },
              }
            : n
        )
      );
      setRenameNodeId(null);
      setRenameOpensDialog(false);
      if (shouldOpenDialog) openNodeDialog();
    },
    [renameDraft, renameOpensDialog, setNodes, openNodeDialog]
  );

  const togglePanel = useCallback((panel: Exclude<RightPanel, null>) => {
    setRightPanel((prev) => (prev === panel ? null : panel));
  }, []);

  const pushHistory = useCallback(
    (label = "Edit workflow") => {
      history.push(nodes, edges, label);
    },
    [history, nodes, edges]
  );

  // M13.2.10 — clear single-step Undo when switching workflows.
  useEffect(() => {
    history.clear();
    configHistoryArmedRef.current = false;
    historyPushedRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only on workflow switch
  }, [workflowId]);

  const applyEditorSession = useCallback(
    (session: WorkflowEditorSession) => {
      setEditorSession(session);
      setNodes((prev) =>
        prev.map((n) => ({
          ...n,
          data: {
            ...n.data,
            cacheDirty: Boolean(session.dirtyNodes?.[n.id]?.dirty),
          },
        }))
      );
    },
    [setNodes]
  );

  useEffect(() => {
    if (!workflowId) return;
    workflowsApi
      .getEditorSession(workflowId)
      .then(applyEditorSession)
      .catch(() => setEditorSession(null));
  }, [workflowId, applyEditorSession]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && rightPanel) {
        e.preventDefault();
        setRightPanel(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rightPanel]);

  // After Execute finishes, open the results modal briefly and sync editor
  // session from the production run so Result expression Preview is not STALE.
  useEffect(() => {
    if (prevRunningRef.current && !running && latestRun) {
      const done =
        latestRun.status === "succeeded" ||
        latestRun.status === "failed" ||
        latestRun.status === "cancelled";
      if (done) {
        setResultsDialogOpen(true);
        const t = window.setTimeout(() => {
          setResultsDialogOpen(false);
        }, 12000);
        if (latestRun.status === "succeeded" && workflowId && latestRun.id) {
          void workflowsApi
            .syncEditorSessionFromRun(workflowId, latestRun.id)
            .then((res) => {
              if (res?.session) applyEditorSession(res.session);
            })
            .catch(() => {
              /* best-effort */
            });
        }
        prevRunningRef.current = Boolean(running);
        return () => window.clearTimeout(t);
      }
    }
    prevRunningRef.current = Boolean(running);
  }, [running, latestRun, workflowId, applyEditorSession]);

  useEffect(() => {
    // A save we just sent must not replace in-progress canvas edits.
    if (suppressDefinitionReset.current) {
      suppressDefinitionReset.current = false;
      return;
    }
    setNodes(toFlowNodes(definition, latestRun, Boolean(running)));
    setEdges(toFlowEdges(definition));
    setWorkflowSettings(definition.settings || { timezone: "UTC" });
    // Intentionally omit latestRun/running — status patches are applied below so
    // canvas drag positions are not reset on every poll tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- definition-driven reset only
  }, [definition, setNodes, setEdges]);

  useEffect(() => {
    const runActive =
      Boolean(running) ||
      latestRun?.status === "running" ||
      latestRun?.status === "queued" ||
      latestRun?.status === "waiting";
    const stepByNode = new Map(
      (latestRun?.steps || []).map((s) => [s.nodeId, s])
    );
    const edgeSnapshot = edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
    }));
    setNodes((prev) => {
      const onPath = executionReachableNodeIds({
        version: 1,
        nodes: prev.map((n) => ({
          id: n.id,
          type: (n.type || "ai") as WorkflowNodeType,
          position: n.position,
          data: (n.data || {}) as WorkflowNodeData,
        })),
        edges: edgeSnapshot,
      });
      return prev.map((n) => {
        const step = stepByNode.get(n.id);
        if (!step) {
          return {
            ...n,
            data: {
              ...n.data,
              runStatus:
                runActive && onPath.has(n.id) ? "pending" : undefined,
              runPreview: undefined,
            },
          };
        }
        const preview =
          String(step.status) === "failed"
            ? nodeFailureDisplay({ error: step.error, output: step.output }).preview
            : step.output != null
              ? formatStepOutput(step.output)
              : "";
        return {
          ...n,
          data: {
            ...n.data,
            runStatus: step.status,
            runPreview: preview ? preview.slice(0, 120) : undefined,
          },
        };
      });
    });
  }, [latestRun, running, setNodes, edges]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) || null,
    [nodes, selectedId]
  );

  const isSimplePassThrough = useMemo(() => {
    const types = new Set(nodes.map((n) => n.type));
    return (
      nodes.length === 2 &&
      (types.has("trigger") || types.has("schedule") || types.has("webhook")) &&
      types.has("result") &&
      !types.has("ai") &&
      !types.has("bot")
    );
  }, [nodes]);

  /**
   * Pinning freezes a node's last output so re-running does not re-hit a slow
   * or paid call. The pin lives in node data, so it saves with the workflow.
   */

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      setEdges((eds) => {
        const exists = eds.some(
          (e) =>
            e.source === connection.source &&
            e.target === connection.target &&
            (e.sourceHandle || null) === (connection.sourceHandle || null)
        );
        if (exists) return eds;
        const targetNode = nodes.find((n) => n.id === connection.target);
        const loopContinue =
          String(targetNode?.type || "") === "loop" &&
          String(connection.targetHandle || "") === "continue";
        return addEdge(
          {
            ...connection,
            id: uniqueEdgeId(
              connection.source,
              connection.target,
              connection.sourceHandle
            ),
            data: loopContinue ? { loopContinue: true } : {},
          },
          eds
        );
      });
    },
    [setEdges, nodes]
  );

  const onSelectionChange = useCallback(
    (params: OnSelectionChangeParams) => {
      const ids = new Set(params.nodes.map((n) => n.id));
      setSelectedIds(ids);
      selectedIdRef.current = params.nodes[0]?.id || null;
    },
    []
  );

  const buildDefinition = useCallback((): WorkflowDefinition => {
    const withAi = autoWireAiPrompt(nodes, edges);
    const wired = autoWireResultMapFrom(withAi, edges);
    const normalizedNodes = normalizeDefinitionSwitchNodes(wired);
    return {
      version: 1,
      settings: {
        ...(workflowSettings || {}),
        timezone: workflowSettings?.timezone || "UTC",
      },
      nodes: normalizedNodes.map((n) => {
        const data = { ...(n.data || {}) } as WorkflowNodeData & {
          runStatus?: unknown;
          runPreview?: unknown;
        };
        delete data.runStatus;
        delete data.runPreview;
        delete data.cacheDirty;
        return {
          id: n.id,
          type: (n.type || "ai") as WorkflowNodeType,
          position: normalizeFlowPosition(n.position),
          data,
        };
      }),
      edges: edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle,
        targetHandle: e.targetHandle,
      })),
    };
  }, [nodes, edges, workflowSettings]);

  const rememberSaved = useCallback((def: WorkflowDefinition) => {
    lastSavedKey.current = persistFingerprint(def, name);
    autosaveFailedKey.current = null;
    setAutosaveNote("Saved");
  }, [name]);

  useEffect(() => {
    lastSavedKey.current = null;
    autosaveFailedKey.current = null;
    setAutosaveNote("");
  }, [workflowId]);

  useEffect(() => {
    if (historicalView || !workflowId) return;

    const localIds = nodes
      .map((n) => n.id)
      .slice()
      .sort()
      .join("\0");
    const serverIds = (definition.nodes || [])
      .map((n) => n.id)
      .slice()
      .sort()
      .join("\0");
    const def = buildDefinition();
    const key = persistFingerprint(def, name);

    if (lastSavedKey.current === null) {
      // Wait until the canvas has loaded this workflow before treating
      // the current graph as the saved baseline.
      if (localIds !== serverIds) return;
      lastSavedKey.current = key;
      return;
    }
    if (key === lastSavedKey.current) return;
    if (key === autosaveFailedKey.current) return;

    setAutosaveNote("");
    const timer = window.setTimeout(() => {
      void (async () => {
        const current = buildDefinition();
        const currentKey = persistFingerprint(current, name);
        if (currentKey === lastSavedKey.current) return;
        if (currentKey === autosaveFailedKey.current) return;
        suppressDefinitionReset.current = true;
        try {
          await onSaveRef.current(current, { quiet: true });
          lastSavedKey.current = currentKey;
          autosaveFailedKey.current = null;
          setAutosaveNote("Saved");
        } catch {
          suppressDefinitionReset.current = false;
          autosaveFailedKey.current = currentKey;
          setAutosaveNote("Couldn't save");
          toast.error("Couldn't autosave");
        }
      })();
    }, AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [
    nodes,
    edges,
    workflowSettings,
    name,
    definition,
    workflowId,
    historicalView,
    buildDefinition,
  ]);

  const invalidateEditorCache = useCallback(
    async (event: EditorInvalidationEvent) => {
      if (!workflowId) return;
      try {
        const res = await workflowsApi.invalidateEditorSession(workflowId, {
          definition: buildDefinition(),
          event,
        });
        applyEditorSession(res.session);
      } catch {
        // Session invalidation is best-effort; partial runs still reconcile server-side.
      }
    },
    [workflowId, buildDefinition, applyEditorSession]
  );

  const onReconnect = useCallback(
    (oldEdge: Edge, newConnection: Connection) => {
      if (!newConnection.source || !newConnection.target) return;
      const edgesWithoutOld = edges.filter((e) => e.id !== oldEdge.id);
      if (
        !isValidWorkflowConnection(newConnection, nodes, edgesWithoutOld)
      ) {
        toast.error(
          getConnectionRejectMessage(newConnection, nodes, edgesWithoutOld)
        );
        return;
      }
      pushHistory("Reconnect");
      configHistoryArmedRef.current = false;
      setEdges((eds) => {
        const next = reconnectEdge(oldEdge, newConnection, eds);
        return next.map((e) => {
          if (
            e.source === newConnection.source &&
            e.target === newConnection.target &&
            (e.sourceHandle || null) === (newConnection.sourceHandle || null) &&
            (e.targetHandle || null) === (newConnection.targetHandle || null)
          ) {
            const targetNode = nodes.find((n) => n.id === e.target);
            const loopContinue =
              String(targetNode?.type || "") === "loop" &&
              String(e.targetHandle || "") === "continue";
            return {
              ...e,
              data: {
                ...(e.data || {}),
                loopContinue: loopContinue || undefined,
              },
            };
          }
          return e;
        });
      });
      void invalidateEditorCache({
        type: "edge_reconnect",
        edgeId: oldEdge.id,
        previous: {
          source: oldEdge.source,
          target: oldEdge.target,
          sourceHandle: oldEdge.sourceHandle ?? null,
          targetHandle: oldEdge.targetHandle ?? null,
        },
        current: {
          source: newConnection.source,
          target: newConnection.target,
          sourceHandle: newConnection.sourceHandle ?? null,
          targetHandle: newConnection.targetHandle ?? null,
        },
      });
    },
    [nodes, edges, pushHistory, setEdges, invalidateEditorCache]
  );

  const togglePin = useCallback(
    (nodeId: string) => {
      const step = latestRun?.steps?.find((s) => s.nodeId === nodeId);
      const sessionResult = editorSession?.nodeResults?.[nodeId];
      const node = nodes.find((n) => n.id === nodeId);
      const wasPinned = Boolean((node?.data as WorkflowNodeData)?.pinned);
      const nodeType = String(
        node?.type || (node?.data as WorkflowNodeData)?.nodeType
      );
      const portOutputs = sessionResult?.portOutputs;
      let pinnedNow = false;
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id !== nodeId) return n;
          const data = n.data as WorkflowNodeData;
          if (data.pinned) {
            const {
              pinned: _p,
              pinnedOutput: _o,
              pinnedItems: _i,
              pinnedPortOutputs: _pp,
              ...rest
            } = data;
            return { ...n, data: rest };
          }
          pinnedNow = true;
          if (nodeType === "switch" && portOutputs) {
            return {
              ...n,
              data: {
                ...data,
                pinned: true,
                pinnedOutput:
                  sessionResult?.output ?? step?.output ?? { pinned: true },
                pinnedItems: Array.isArray(sessionResult?.items)
                  ? sessionResult.items
                  : undefined,
                pinnedPortOutputs: portOutputs,
              },
            };
          }
          return {
            ...n,
            data: {
              ...data,
              pinned: true,
              pinnedOutput: sessionResult?.output ?? step?.output ?? null,
              pinnedItems: Array.isArray(sessionResult?.items)
                ? sessionResult.items
                : undefined,
            },
          };
        })
      );
      void invalidateEditorCache({
        type: "pin",
        nodeId,
        unpinned: wasPinned,
      });
      if (pinnedNow && !step && !sessionResult) {
        toast.message("Pinned with an empty output — run the node once first");
      } else if (pinnedNow && nodeType === "switch" && !portOutputs) {
        toast.message(
          "Run this Switch step first to pin per-rule outputs"
        );
      } else {
        toast.success(
          pinnedNow
            ? "Output pinned — Save to keep it"
            : "Pin removed — Save to keep it"
        );
      }
    },
    [latestRun, setNodes, nodes, invalidateEditorCache, editorSession]
  );

  const parseRunInput = useCallback((): Record<string, unknown> => {
    const raw = runInput.trim();
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { message: parsed };
    } catch {
      return { message: raw };
    }
  }, [runInput]);

  const executeNodeStep = useCallback(
    async (nodeId: string) => {
      if (!workflowId) {
        toast.error("Save the workflow first");
        return;
      }
      const region = findLoopRegionForNode(nodeId, nodes, edges);
      if (region) {
        const isLoop = region.loopId === nodeId;
        toast.error(
          isLoop
            ? "Loop runs as a complete region. Use Run to a node after Done, or Execute workflow."
            : "Iteration-level rerun inside Loop isn't supported yet. Use Execute workflow or Run to a node after Done."
        );
        return;
      }
      const target = nodes.find((n) => n.id === nodeId);
      if (
        target?.type === "instagram" &&
        String(target.data?.resource || "") === "insights" &&
        workspaceId &&
        String(target.data?.credentialId || "").trim()
      ) {
        try {
          const { workflowCredentialsApi } = await import(
            "@/modules/workflows/api"
          );
          const {
            credentialHasInsightsPermission,
            insightsPermissionBlockedMessage,
          } = await import("@/modules/workflows/instagramPermissions");
          const list = await workflowCredentialsApi.list(workspaceId);
          const cred = list.find(
            (c) => c.id === String(target.data?.credentialId || "")
          );
          if (credentialHasInsightsPermission(cred) === false) {
            toast.error(insightsPermissionBlockedMessage());
            return;
          }
        } catch {
          // Backend assertInsightsPermission remains authoritative.
        }
      }
      setExecutingNode(nodeId);
      setNodes((prev) =>
        prev.map((n) =>
          n.id === nodeId
            ? { ...n, data: { ...n.data, runStatus: "running" } }
            : n
        )
      );
      try {
        const def = buildDefinition();
        const idempotencyKey =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `canvas-step-${Date.now()}`;
        const res = await workflowsApi.executeNodeStep(workflowId, nodeId, {
          definition: def,
          input: parseRunInput(),
          idempotencyKey,
        });
        if (res.async && res.run?.id) {
          onLatestRunChange?.(res.run);
          let finalRun = res.run;
          for (let i = 0; i < 900; i += 1) {
            finalRun = await workflowsApi.getRun(workflowId, res.run.id);
            onLatestRunChange?.(finalRun);
            if (
              ["succeeded", "failed", "cancelled", "succeeded_with_errors"].includes(
                String(finalRun.status || "")
              )
            ) {
              break;
            }
            await new Promise((r) => setTimeout(r, i < 10 ? 400 : 1000));
          }
          try {
            const synced = await workflowsApi.syncEditorSessionFromRun(
              workflowId,
              finalRun.id
            );
            if (synced?.session) applyEditorSession(synced.session);
          } catch {
            if (res.session) applyEditorSession(res.session);
          }
          const step = (finalRun.steps || []).find((s) => s.nodeId === nodeId);
          if (finalRun.status === "failed" || step?.status === "failed") {
            toast.error(
              nodeFailureDisplay({
                error: step?.error || finalRun.error,
                output: step?.output,
              }).toast
            );
          } else {
            toast.success("Node executed");
          }
          return;
        }

        applyEditorSession(res.session);
        const results = res.results || {};
        const result = results[nodeId];
        setNodes((prev) =>
          prev.map((n) => {
            const r = results[n.id];
            if (!r) return n;
            const preview =
              r.status === "failed"
                ? nodeFailureDisplay(r).preview.slice(0, 160)
                : r.output != null
                  ? formatStepOutput(r.output).slice(0, 120)
                  : "";
            return {
              ...n,
              data: {
                ...n.data,
                runStatus: r.status,
                runPreview: preview || undefined,
              },
            };
          })
        );
        if (result?.status === "failed") {
          toast.error(nodeFailureDisplay(result).toast);
        } else {
          toast.success("Node executed");
        }
      } catch (err) {
        setNodes((prev) =>
          prev.map((n) =>
            n.id === nodeId
              ? { ...n, data: { ...n.data, runStatus: "failed" } }
              : n
          )
        );
        toast.error(err instanceof Error ? err.message : "Execution failed");
      } finally {
        setExecutingNode(null);
      }
    },
    [
      workflowId,
      parseRunInput,
      setNodes,
      buildDefinition,
      nodes,
      edges,
      applyEditorSession,
      onLatestRunChange,
    ]
  );

  const toggleDisableNode = useCallback(
    (nodeId: string) => {
      pushHistory("Toggle disable");
      configHistoryArmedRef.current = false;
      setNodes((prev) =>
        prev.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                data: {
                  ...n.data,
                  disabled: !(n.data as WorkflowNodeData).disabled,
                },
              }
            : n
        )
      );
      invalidateEditorCache({ type: "disabled", nodeId });
    },
    [pushHistory, setNodes, invalidateEditorCache]
  );

  const duplicateSelection = useCallback(
    (explicitIds?: Iterable<string> | string) => {
      const ids =
        typeof explicitIds === "string"
          ? new Set([explicitIds])
          : explicitIds
            ? new Set(Array.from(explicitIds))
            : selectedIds;
      if (ids.size === 0) {
        toast.error("Select nodes to duplicate");
        return;
      }
      pushHistory("Duplicate node");
      const snap = duplicateSnapshot(nodes, edges, ids);
      setNodes((prev) => [...prev, ...snap.nodes]);
      setEdges((prev) => [...prev, ...snap.edges]);
      setSelectedIds(new Set(snap.nodes.map((n) => n.id)));
      toast.success("Duplicated");
    },
    [selectedIds, nodes, edges, pushHistory, setNodes, setEdges]
  );

  const copySelection = useCallback(
    async (explicitIds?: Iterable<string> | string) => {
      const ids =
        typeof explicitIds === "string"
          ? new Set([explicitIds])
          : explicitIds
            ? new Set(Array.from(explicitIds))
            : selectedIds;
      if (ids.size === 0) {
        toast.error("Select nodes to copy");
        return;
      }
      const snap = serializeSelection(nodes, edges, ids);
      await writeClipboard(snap);
      toast.success("Copied to clipboard");
    },
    [selectedIds, nodes, edges]
  );

  const pasteSelection = useCallback(async () => {
    const snap = await readClipboard();
    if (!snap) {
      toast.error("Nothing to paste");
      return;
    }
    pushHistory("Paste nodes");
    const pasted = pasteSnapshot(snap);
    setNodes((prev) => [...prev, ...pasted.nodes]);
    setEdges((prev) => [...prev, ...pasted.edges]);
    setSelectedIds(new Set(pasted.nodes.map((n) => n.id)));
    toast.success("Pasted");
  }, [pushHistory, setNodes, setEdges]);

  const tidyWorkflow = useCallback(async () => {
    try {
      const result = await layoutWorkflowGraph({ nodes, edges });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }

      // One undo entry for the whole Tidy (positions only).
      pushHistory("Tidy layout");
      setNodes((prev) =>
        prev.map((n, index) => {
          const pos = result.positions[n.id];
          if (!pos) {
            return {
              ...n,
              position: normalizeFlowPosition(n.position, index),
            };
          }
          return {
            ...n,
            position: normalizeFlowPosition(pos, index),
          };
        })
      );

      // Positions are UI-only — do not invalidate editor execution cache.
      window.requestAnimationFrame(() => {
        void fitView({ padding: 0.18, duration: 280, maxZoom: 1.15 });
      });
      toast.success("Workflow tidied");
    } catch {
      toast.error("Couldn't tidy this workflow.");
    }
  }, [nodes, edges, pushHistory, setNodes, fitView]);

  const deleteEdge = useCallback(
    (edgeId: string) => {
      const edge = edges.find((e) => e.id === edgeId);
      pushHistory("Delete connection");
      configHistoryArmedRef.current = false;
      setEdges((prev) => prev.filter((e) => e.id !== edgeId));
      setSelectedEdgeId(null);
      if (edge?.target) {
        void invalidateEditorCache({
          type: "edge",
          targetNodeId: edge.target,
        });
      }
      toast.success("Connection removed");
    },
    [pushHistory, setEdges, edges, invalidateEditorCache]
  );

  const insertNodeOnEdge = useCallback(
    (edgeId: string, libraryNode: LibraryNode) => {
      const edge = edges.find((e) => e.id === edgeId);
      if (!edge) return;
      pushHistory("Insert node");
      configHistoryArmedRef.current = false;
      const source = nodes.find((n) => n.id === edge.source);
      const target = nodes.find((n) => n.id === edge.target);
      if (!source || !target) return;

      const engineType = resolveEngineType(libraryNode);
      const id = `${engineType}-${Date.now()}`;
      const position = {
        x: (source.position.x + target.position.x) / 2,
        y: (source.position.y + target.position.y) / 2,
      };
      const data =
        engineType === "switch"
          ? normalizeSwitchRules(dataFromLibraryNode(
            libraryNode,
            resolveInitialScheduleTimezone(workflowSettings?.timezone)
          ), id)
          : dataFromLibraryNode(
            libraryNode,
            resolveInitialScheduleTimezone(workflowSettings?.timezone)
          );

      setNodes((prev) => [...prev, { id, type: engineType, position, data }]);
      setEdges((prev) => [
        ...prev.filter((e) => e.id !== edgeId),
        {
          id: uniqueEdgeId(edge.source, id, edge.sourceHandle),
          source: edge.source,
          target: id,
          sourceHandle: edge.sourceHandle,
          type: "workflow",
        },
        {
          id: uniqueEdgeId(id, edge.target, edge.targetHandle),
          source: id,
          target: edge.target,
          targetHandle: edge.targetHandle,
          type: "workflow",
        },
      ]);
      setSelected(id);
      setPickerTarget(null);
      setSelectedEdgeId(null);
      toast.message(
        "Step inserted — downstream now receives this node's output unless you reference upstream explicitly."
      );
      void invalidateEditorCache({
        type: "insert_node",
        newNodeId: id,
        downstreamTargets: [edge.target],
      });
      if (engineType === "aiAgent") {
        promptNameNode(id, { openDialogAfter: true });
      } else {
        openNodeDialog();
      }
    },
    [
      edges,
      nodes,
      pushHistory,
      setNodes,
      setEdges,
      setSelected,
      openNodeDialog,
      promptNameNode,
      invalidateEditorCache,
      workflowSettings,
    ]
  );

  const appendNodeAfter = useCallback(
    (sourceId: string, libraryNode: LibraryNode, sourceHandle?: string | null) => {
      const source = nodes.find((n) => n.id === sourceId);
      if (!source) return;
      pushHistory("Add node");
      configHistoryArmedRef.current = false;
      const engineType = resolveEngineType(libraryNode);
      const id = `${engineType}-${Date.now()}`;
      const position = {
        x: source.position.x + 280,
        y: source.position.y,
      };
      const data =
        engineType === "switch"
          ? normalizeSwitchRules(dataFromLibraryNode(
            libraryNode,
            resolveInitialScheduleTimezone(workflowSettings?.timezone)
          ), id)
          : dataFromLibraryNode(
            libraryNode,
            resolveInitialScheduleTimezone(workflowSettings?.timezone)
          );
      setNodes((prev) => [...prev, { id, type: engineType, position, data }]);
      setEdges((prev) => [
        ...prev,
        {
          id: uniqueEdgeId(sourceId, id, sourceHandle),
          source: sourceId,
          target: id,
          sourceHandle: sourceHandle || undefined,
          type: "workflow",
        },
      ]);
      setSelected(id);
      setPickerTarget(null);
      toast.success(`Added ${libraryNode.name}`);
      if (engineType === "aiAgent") {
        promptNameNode(id, { openDialogAfter: true });
      } else {
        openNodeDialog();
      }
    },
    [
      nodes,
      pushHistory,
      setNodes,
      setEdges,
      setSelected,
      openNodeDialog,
      promptNameNode,
      workflowSettings,
    ]
  );

  const appendResourceToAgent = useCallback(
    (
      targetId: string,
      targetHandle: string,
      libraryNode: LibraryNode
    ) => {
      const target = nodes.find((n) => n.id === targetId);
      if (!target) return;
      const engineType = resolveEngineType(libraryNode);
      const contract = getNodeContract(engineType);
      const outPort =
        (contract.outputs || []).find((p) => enrichPort(p).connectionKind === "auxiliary") ||
        contract.outputs?.[0];
      const sourceHandle = outPort?.id || "model";
      const typed = validateTypedConnection({
        sourceType: engineType,
        targetType: String(target.type),
        sourceHandle,
        targetHandle,
        existingEdges: edges,
        sourceId: "new",
        targetId,
      });
      if (!typed.ok) {
        toast.error(typed.message);
        return;
      }
      pushHistory("Add node");
      configHistoryArmedRef.current = false;
      const id = `${engineType}-${Date.now()}`;
      const position = {
        x: target.position.x + (targetHandle === "tools" ? 40 : -40),
        y: target.position.y - 120,
      };
      const data = dataFromLibraryNode(
            libraryNode,
            resolveInitialScheduleTimezone(workflowSettings?.timezone)
          );
      setNodes((prev) => [...prev, { id, type: engineType, position, data }]);
      setEdges((prev) => [
        ...prev,
        {
          id: uniqueEdgeId(id, targetId, `${sourceHandle}->${targetHandle}`),
          source: id,
          target: targetId,
          sourceHandle,
          targetHandle,
          type: "workflow",
        },
      ]);
      setSelected(id);
      setPickerTarget(null);
      toast.success(`Connected ${libraryNode.name}`);
      void invalidateEditorCache({ type: "edge", targetNodeId: targetId });
    },
    [
      nodes,
      edges,
      pushHistory,
      setNodes,
      setEdges,
      setSelected,
      invalidateEditorCache,
      workflowSettings,
    ]
  );

  const handlePickerPick = useCallback(
    (libraryNode: LibraryNode) => {
      if (!pickerTarget) return;
      if (pickerTarget.kind === "insert") {
        insertNodeOnEdge(pickerTarget.edgeId, libraryNode);
      } else if (pickerTarget.kind === "resource") {
        appendResourceToAgent(
          pickerTarget.targetId,
          pickerTarget.targetHandle,
          libraryNode
        );
      } else {
        appendNodeAfter(
          pickerTarget.sourceId,
          libraryNode,
          pickerTarget.sourceHandle
        );
      }
    },
    [pickerTarget, insertNodeOnEdge, appendNodeAfter, appendResourceToAgent]
  );

  const flowEdges = useMemo(
    () =>
      edges.map((e) => {
        const auxiliary = isAuxiliaryEdge(e, nodes);
        let resourceLabel: string | undefined;
        if (auxiliary) {
          const target = nodes.find((n) => n.id === e.target);
          if (target) {
            try {
              const ports = getNodeContract(
                String(target.type) as WorkflowNodeType
              ).inputs;
              const port = ports.find(
                (p) => p.id === (e.targetHandle || "main")
              );
              if (port) {
                resourceLabel = resourceEdgeLabelForDataType(
                  enrichPort(port).dataType
                );
              }
            } catch {
              resourceLabel = "Resource";
            }
          }
        }
        return {
          ...e,
          type: "workflow",
          className: "group",
          data: {
            ...(e.data || {}),
            auxiliary,
            resourceLabel,
            onDelete: deleteEdge,
            onInsert: auxiliary
              ? undefined
              : (id: string) =>
                  setPickerTarget({ kind: "insert", edgeId: id }),
          },
          selected: e.id === selectedEdgeId,
        };
      }),
    [edges, nodes, deleteEdge, selectedEdgeId]
  );

  const insertAiBetween = useCallback(
    (type: "ai" | "bot" = "ai") => {
      const start = nodes.find((n) => START_TYPES.has(String(n.type)));
      const result = nodes.find((n) => n.type === "result");
      if (!start || !result) {
        toast.error("Need both a start node and Result");
        return;
      }

      const id = `${type}-${Date.now()}`;
      const data = defaultDataForType(type);
      const position = {
        x: (start.position.x + result.position.x) / 2,
        y: start.position.y,
      };

      setNodes((prev) => [
        ...prev.map((n) =>
          n.type === "result"
            ? { ...n, data: { ...n.data, mapFrom: `{{steps.${id}.text}}` } }
            : n
        ),
        { id, type, position, data },
      ]);
      setEdges((eds) => {
        const withoutDirect = eds.filter(
          (e) => !(e.source === start.id && e.target === result.id)
        );
        return [
          ...withoutDirect,
          { id: uniqueEdgeId(start.id, id), source: start.id, target: id },
          { id: uniqueEdgeId(id, result.id), source: id, target: result.id },
        ];
      });
      setSelected(id);
      setLocalError(null);
      toast.success(
        type === "bot"
          ? "Bot node inserted — pick a Keyword Assistant in Settings"
          : "AI node inserted — it runs on the default model"
      );
    },
    [nodes, setNodes, setEdges, setSelected]
  );

  const applyAiTemplate = () => {
    if (
      nodes.length > 0 &&
      !confirm("Replace the current canvas with Trigger → AI → Result?")
    ) {
      return;
    }
    const tpl = aiTemplateDefinition();
    setNodes(toFlowNodes(tpl));
    setEdges(toFlowEdges(tpl));
    setSelected("ai-1");
    setLocalError(null);
    toast.success("Applied AI workflow template");
  };

  const applyEmailTemplate = () => {
    if (
      nodes.length > 0 &&
      !confirm(
        "Replace the current canvas with Schedule → AI → Email → Result?"
      )
    ) {
      return;
    }
    const tpl = emailTemplateDefinition();
    setNodes(toFlowNodes(tpl));
    setEdges(toFlowEdges(tpl));
    setSelected("ai-1");
    setLocalError(null);
    toast.success("Applied schedule + email template");
  };

  const deleteSelected = useCallback(() => {
    const id = selectedIdRef.current || selectedId;
    if (!id) {
      toast.error("Click a node on the canvas first, then delete");
      return;
    }
    const node = nodes.find((n) => n.id === id);
    if (!node) {
      toast.error("Selected node not found");
      return;
    }

    // Triggers/schedules/webhooks are deletable — Execute will require a start node later.
    pushHistory("Delete node");
    configHistoryArmedRef.current = false;
    const remaining = nodes.filter((n) => n.id !== id);
    setNodes(remaining);
    setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
    setSelected(null);
    setLocalError(null);
    void invalidateEditorCache({ type: "delete", nodeId: id });
    void removeOrphanedNodeCredentials([node], remaining);
    toast.success(`Deleted “${String(node.data?.label || node.type)}”`);
  }, [selectedId, nodes, setNodes, setEdges, setSelected, pushHistory, invalidateEditorCache]);

  const canvasActions = useMemo(
    () => ({
      getNodeActions: (nodeId: string) => ({
        onExecuteStep: () => void executeNodeStep(nodeId),
        onToggleDisable: () => toggleDisableNode(nodeId),
        onDelete: () => {
          setSelected(nodeId);
          selectedIdRef.current = nodeId;
          deleteSelected();
        },
        // Context-menu / node toolbar: duplicate THIS node even if canvas
        // selection was cleared when the menu opened.
        onDuplicate: () => {
          setSelected(nodeId);
          selectedIdRef.current = nodeId;
          duplicateSelection(nodeId);
        },
        onCopy: () => {
          setSelected(nodeId);
          selectedIdRef.current = nodeId;
          void copySelection(nodeId);
        },
        onRename: () => {
          const node = nodes.find((n) => n.id === nodeId);
          setRenameDraft(String(node?.data?.label || ""));
          setRenameOpensDialog(false);
          setRenameNodeId(nodeId);
        },
        onOpen: () => {
          setSelected(nodeId);
          openNodeDialog();
        },
        onTidy: tidyWorkflow,
        onSelectAll: () => setSelectedIds(new Set(nodes.map((n) => n.id))),
        onClearSelection: () => setSelectedIds(new Set()),
      }),
      onAddNextStep: (nodeId: string, sourceHandle?: string | null) => {
        const node = nodes.find((n) => n.id === nodeId);
        if (!node) return;
        const data = (node.data || {}) as WorkflowNodeData;
        if (node.type === "aiAgent" && data.needsNaming) {
          toast.message("Name this Basic AI Agent before adding the next step.");
          promptNameNode(nodeId, { openDialogAfter: false });
          return;
        }
        const typed = validateTypedConnection({
          sourceType: String(node.type),
          targetType: "set",
          sourceHandle: sourceHandle || "main",
          targetHandle: "main",
        });
        // Part 12A: do not open execution node picker from auxiliary outputs.
        if (typed.ok && typed.connectionKind === "auxiliary") {
          toast.message("Connect this resource to an AI Agent auxiliary port.");
          return;
        }
        if (
          String(node.type).endsWith("ProviderTest") ||
          [
            "aiModelProviderTest",
            "aiToolProviderTest",
            "aiMemoryProviderTest",
            "aiChatModel",
            "aiCalculatorTool",
            "aiHttpTool",
          ].includes(String(node.type))
        ) {
          toast.message("Connect this resource to an AI Agent auxiliary port.");
          return;
        }
        setPickerTarget({ kind: "append", sourceId: nodeId, sourceHandle });
      },
      onAddResource: (nodeId: string, targetHandle: string) => {
        if (!isAiMemoryRuntimeSupported() && targetHandle === "memory") {
          toast.message("Memory is not supported yet.");
          return;
        }
        const node = nodes.find((n) => n.id === nodeId);
        if (!node) return;
        try {
          const port = getNodeContract(
            String(node.type) as WorkflowNodeType
          ).inputs.find((p) => p.id === targetHandle);
          if (!port) {
            toast.error("Unknown resource port");
            return;
          }
          const dataType = enrichPort(port).dataType;
          if (dataType === "workflow-items") {
            toast.error("That port is for workflow data, not AI resources.");
            return;
          }
          if (port.maxConnections === 1) {
            const taken = edges.some(
              (e) =>
                e.target === nodeId &&
                String(e.targetHandle || "") === String(targetHandle)
            );
            if (taken) {
              toast.error(
                dataType === "ai-model"
                  ? "Only one Chat Model can be connected."
                  : `Only one connection allowed on ${port.label || port.id}.`
              );
              return;
            }
          }
          setPickerTarget({
            kind: "resource",
            targetId: nodeId,
            targetHandle,
            dataType,
          });
        } catch {
          toast.error("Could not open resource picker");
        }
      },
    }),
    [
      executeNodeStep,
      toggleDisableNode,
      duplicateSelection,
      copySelection,
      deleteSelected,
      setSelected,
      openNodeDialog,
      tidyWorkflow,
      nodes,
      edges,
      promptNameNode,
    ]
  );

  const clearSelected = useCallback(() => {
    const id = selectedIdRef.current || selectedId;
    if (!id) {
      toast.error("Select a node first");
      return;
    }
    const node = nodes.find((n) => n.id === id);
    if (!node) {
      toast.error("Selected node not found");
      return;
    }

    const data = (node.data || {}) as WorkflowNodeData;
    const configured =
      Boolean(data.assistantId) ||
      Boolean(data.url) ||
      Boolean(data.to) ||
      Boolean(data.documentId) ||
      Boolean(data.prompt && data.prompt !== "{{input}}") ||
      (Array.isArray(data.mappings) &&
        data.mappings.some((m) => m.key || (m.value && m.value !== "{{input}}")));

    if (
      configured &&
      !confirm(
        `Clear configuration for “${String(data.label || node.type)}”? This resets fields but keeps the node and connections.`
      )
    ) {
      return;
    }

    const engineType = (node.type || "noop") as WorkflowNodeType;
    const reset = defaultDataForType(
      engineType,
      resolveInitialScheduleTimezone(workflowSettings?.timezone)
    );
    setNodes((prev) =>
      prev.map((n) =>
        n.id === id
          ? {
              ...n,
              data: {
                ...reset,
                libraryId: data.libraryId,
                libraryCategory: data.libraryCategory,
                libraryProvider: data.libraryProvider,
                available: data.available,
                label: data.label || reset.label,
              },
            }
          : n
      )
    );
    setLocalError(null);
    toast.success("Node configuration cleared");
  }, [selectedId, nodes, setNodes]);

  const addLibraryNode = (libraryNode: LibraryNode) => {
    setLocalError(null);
    if (!libraryNode.available) {
      toast.message(`${libraryNode.name} isn't available yet`);
      return;
    }
    const engineType = resolveEngineType(libraryNode);

    if (
      engineType === "errorTrigger" &&
      nodes.some((n) => n.type === "errorTrigger")
    ) {
      toast.message(
        "This workflow already has an Error Trigger. Error Workflows need exactly one."
      );
      return;
    }

    // Dropping an AI/Bot/Agent into a bare Start → Result flow should splice it in.
    if (
      (engineType === "ai" ||
        engineType === "bot" ||
        engineType === "aiAgent") &&
      isSimplePassThrough
    ) {
      if (engineType === "aiAgent") {
        // Splice Agent between start and result, then name it.
        const start = nodes.find((n) =>
          ["trigger", "schedule", "webhook", "workflowTrigger", "errorTrigger"].includes(
            String(n.type)
          )
        );
        const result = nodes.find((n) => n.type === "result");
        if (start && result) {
          pushHistory("Add node");
          configHistoryArmedRef.current = false;
          const id = `aiAgent-${Date.now()}`;
          const data = dataFromLibraryNode(
            libraryNode,
            resolveInitialScheduleTimezone(workflowSettings?.timezone)
          );
          const position = {
            x: (start.position.x + result.position.x) / 2,
            y: start.position.y,
          };
          setNodes((prev) => [
            ...prev.map((n) =>
              n.type === "result"
                ? {
                    ...n,
                    data: {
                      ...n.data,
                      mapFrom: `{{steps.${id}.text}}`,
                    },
                  }
                : n
            ),
            { id, type: "aiAgent", position, data },
          ]);
          setEdges((eds) => {
            const withoutDirect = eds.filter(
              (e) => !(e.source === start.id && e.target === result.id)
            );
            return [
              ...withoutDirect,
              {
                id: uniqueEdgeId(start.id, id),
                source: start.id,
                target: id,
                type: "workflow",
              },
              {
                id: uniqueEdgeId(id, result.id),
                source: id,
                target: result.id,
                type: "workflow",
              },
            ];
          });
          setSelected(id);
          setRightPanel(null);
          promptNameNode(id, { openDialogAfter: true });
          return;
        }
      }
      insertAiBetween(engineType as "ai" | "bot");
      setRightPanel(null);
      openNodeDialog();
      return;
    }

    const id = `${engineType}-${Date.now()}`;
    setNodes((prev) => [
      ...prev,
      {
        id,
        type: engineType,
        position: { x: 160 + prev.length * 36, y: 120 + prev.length * 28 },
        data: dataFromLibraryNode(
            libraryNode,
            resolveInitialScheduleTimezone(workflowSettings?.timezone)
          ),
      },
    ]);
    setSelected(id);
    setRightPanel(null);
    if (engineType === "aiAgent") {
      promptNameNode(id, { openDialogAfter: true });
    } else {
      openNodeDialog();
    }
    toast.success(`Added ${libraryNode.name}`);
  };

  const performUndo = useCallback(() => {
    if (!history.canUndo) return;
    const prev = history.undo();
    if (!prev) return;
    setNodes(
      prev.nodes.map((n, index) => ({
        ...n,
        position: normalizeFlowPosition(n.position, index),
      }))
    );
    setEdges(prev.edges);
    configHistoryArmedRef.current = false;
    toast.message("Undid last change");
  }, [history, setNodes, setEdges]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (target?.isContentEditable) return;
      if (target?.closest?.("[contenteditable='true']")) return;
      if (target?.closest?.(".cm-editor, .monaco-editor, [role='textbox']")) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key === "c") {
        e.preventDefault();
        void copySelection();
        return;
      }
      if (mod && e.key === "v") {
        e.preventDefault();
        void pasteSelection();
        return;
      }
      if (mod && e.key === "d") {
        e.preventDefault();
        duplicateSelection();
        return;
      }
      if (mod && e.key === "a") {
        e.preventDefault();
        setSelectedIds(new Set(nodes.map((n) => n.id)));
        return;
      }
      if (mod && e.key === "z" && !e.shiftKey) {
        e.preventDefault();
        performUndo();
        return;
      }
      if (e.key === "F2" && selectedId) {
        e.preventDefault();
        const node = nodes.find((n) => n.id === selectedId);
        setRenameDraft(String(node?.data?.label || ""));
        setRenameOpensDialog(false);
        setRenameNodeId(selectedId);
        return;
      }
      if (e.shiftKey && e.altKey && (e.key === "t" || e.key === "T")) {
        e.preventDefault();
        void tidyWorkflow();
        return;
      }
      if (e.key === "Escape") {
        setSelectedIds(new Set());
        setRenameNodeId(null);
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        if (selectedEdgeId) {
          deleteEdge(selectedEdgeId);
          return;
        }
        deleteSelected();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    deleteSelected,
    copySelection,
    pasteSelection,
    duplicateSelection,
    nodes,
    edges,
    performUndo,
    selectedId,
    selectedEdgeId,
    deleteEdge,
    tidyWorkflow,
  ]);

  const updateSelectedData = (patch: WorkflowNodeData) => {
    if (!selectedId) return;
    const prev = (selectedNode?.data || {}) as WorkflowNodeData;
    const selectedType = String(selectedNode?.type || prev.nodeType || "");
    let nextPatch = patch;

    if (selectedType === "switch") {
      const merged = prunePinnedPortOutputs(
        normalizeSwitchRules({ ...prev, ...patch }, selectedId),
        selectedId
      );
      nextPatch = merged;
      const pruned = pruneInvalidSwitchEdges(edges, selectedId, merged);
      if (pruned.length !== edges.length) {
        setEdges(pruned);
      }
    }

    if (selectedType === "merge" && patch.numberOfInputs !== undefined) {
      const merged = { ...prev, ...patch };
      nextPatch = merged;
      const pruned = pruneInvalidMergeEdges(edges, selectedId, merged);
      if (pruned.length !== edges.length) {
        setEdges(pruned);
      }
    }

    if (
      isExecutionAffectingPatch(nextPatch) &&
      !configHistoryArmedRef.current
    ) {
      pushHistory("Edit node configuration");
      configHistoryArmedRef.current = true;
    }

    if (isExecutionAffectingPatch(nextPatch)) {
      if (
        prev.pinned &&
        patch.pinnedOutput !== undefined &&
        patch.pinnedOutput !== prev.pinnedOutput
      ) {
        void invalidateEditorCache({
          type: "pin",
          nodeId: selectedId,
          pinContentChanged: true,
        });
      } else {
        void invalidateEditorCache({ type: "params", nodeId: selectedId });
      }
    }
    setNodes((prevNodes) =>
      prevNodes.map((n) =>
        n.id === selectedId ? { ...n, data: { ...n.data, ...nextPatch } } : n
      )
    );
  };

  type RunValidationIssue = {
    message: string;
    nodeId?: string;
    nodeLabel?: string;
    preview?: string;
  };

  const validateForRun = (): RunValidationIssue | null => {
    if (!nodes.some((n) => START_TYPES.has(String(n.type)))) {
      return {
        message: "Add a Trigger, Schedule, or Webhook start node before Execute",
      };
    }
    if (!nodes.some((n) => n.type === "result")) {
      return { message: "Add a Result node to finish the workflow" };
    }
    if (edges.length === 0) {
      return {
        message: "Connect nodes by dragging from one handle to another",
      };
    }
    if (isSimplePassThrough) {
      return {
        message:
          "This only echoes input. Insert an AI node (or use a template) for a real reply.",
      };
    }

    const loopCheck = validateLoopGraph(nodes, edges);
    if (!loopCheck.ok) {
      return { message: loopCheck.message || "Invalid Loop topology" };
    }

    for (const n of nodes) {
      const data = (n.data || {}) as WorkflowNodeData;
      if (
        n.type === "integration" ||
        n.type === "migrationUnsupported" ||
        data.available === false
      ) {
        const label = String(data.label || n.type || "node");
        const mig = data.migration as
          | { reasons?: string[] }
          | undefined;
        const reason = String(
          data.migrationReason ||
            (Array.isArray(mig?.reasons) ? mig.reasons[0] : "") ||
            "UNSUPPORTED"
        );
        return {
          nodeId: n.id,
          nodeLabel: label,
          preview: reason,
          message: `Failed at «${label}»: not executable in OpsAi (${reason}). Replace or remove this node.`,
        };
      }
      const issues = getNodeConfigIssues(n.type as WorkflowNodeType, data);
      if (issues.length > 0) {
        const label = String(data.label || n.type || "node");
        return {
          nodeId: n.id,
          nodeLabel: label,
          preview: issues[0],
          message: `Failed at «${label}»: ${issues[0]}`,
        };
      }
    }
    return null;
  };

  const handleSave = async () => {
    try {
      setLocalError(null);
      setLocalErrorNodeId(null);
      if (isSimplePassThrough) {
        toast.message("Saved — tip: insert AI for a real reply");
      }
      const def = buildDefinition();
      setNodes(toFlowNodes(def, latestRun, Boolean(running)));
      suppressDefinitionReset.current = true;
      await onSave(def);
      rememberSaved(def);
    } catch (error) {
      suppressDefinitionReset.current = false;
      const message =
        error instanceof Error ? error.message : "Failed to save workflow";
      setLocalError(message);
      toast.error(message);
    }
  };

  const handleRun = async () => {
    try {
      setLocalError(null);
      setLocalErrorNodeId(null);
      const err = validateForRun();
      if (err) {
        setLocalError(err.message);
        setLocalErrorNodeId(err.nodeId || null);
        toast.error(err.message);
        const focusId =
          err.nodeId ||
          nodes.find((n) =>
            nodeHasMissingConfig(
              n.type as WorkflowNodeType,
              (n.data || {}) as WorkflowNodeData
            )
          )?.id;
        if (focusId) {
          setSelected(focusId);
          // Mark the blocking node like a real run failure (red X); clear stale ticks.
          setNodes((prev) =>
            prev.map((n) => {
              if (n.id === focusId) {
                return {
                  ...n,
                  data: {
                    ...n.data,
                    runStatus: "failed",
                    runPreview: err.preview || "Not executable",
                  },
                };
              }
              if (n.data?.runStatus || n.data?.runPreview) {
                const nextData = { ...n.data };
                delete nextData.runStatus;
                delete nextData.runPreview;
                return { ...n, data: nextData };
              }
              return n;
            })
          );
        }
        return;
      }

      let input: Record<string, unknown> = {};
      const raw = runInput.trim();
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          input =
            parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : { message: parsed };
        } catch {
          input = { message: raw };
        }
      }

      const def = buildDefinition();
      setNodes(toFlowNodes(def, latestRun, Boolean(running)));
      suppressDefinitionReset.current = true;
      try {
        await onSave(def);
        rememberSaved(def);
      } catch (error) {
        suppressDefinitionReset.current = false;
        throw error;
      }
      const webhookNode = def.nodes?.find(
        (n) => (n.type || n.data?.nodeType) === "webhook"
      );
      const responseMode = String(
        (webhookNode?.data as { responseMode?: string } | undefined)
          ?.responseMode || "immediate"
      );
      await onRun({
        ...input,
        source: responseMode === "respondNode" ? "webhook" : "manual",
        ...(responseMode === "respondNode"
          ? { __opsaiWebhookRespondTest: true }
          : {}),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to run workflow";
      setLocalError(message);
      toast.error(message);
    }
  };

  const handlePublish = async () => {
    if (!onPublish) return;
    setPublishing(true);
    try {
      const def = buildDefinition();
      suppressDefinitionReset.current = true;
      try {
        await onSave(def);
        rememberSaved(def);
      } catch (error) {
        suppressDefinitionReset.current = false;
        throw error;
      }
      await onPublish();
      toast.success("Workflow published — schedule triggers are now active");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to publish");
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="flex h-full min-h-[520px] flex-col gap-3">
      {historicalView && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-950 dark:text-amber-100"
          data-testid="historical-run-banner"
        >
          Historical run view — live workflow was deleted. Editing and new
          executions are disabled.
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[180px] flex-1">
          <Label>Workflow name</Label>
          <Input
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            disabled={historicalView}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-9 w-9 shrink-0"
          onClick={() => performUndo()}
          disabled={historicalView || !history.canUndo}
          title={
            history.canUndo
              ? `Undo: ${history.lastLabel || "last change"} (Ctrl+Z)`
              : "Nothing to undo"
          }
          aria-label="Undo"
          data-testid="workflow-undo"
          // history.tick forces re-render when the single Undo slot changes
          data-history-tick={history.tick}
        >
          <Undo2 className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={handleSave}
          disabled={saving || historicalView}
        >
          {saving ? "Saving..." : "Save"}
        </Button>
        {!historicalView && !saving && autosaveNote ? (
          <span
            className="self-center text-xs text-muted-foreground"
            data-testid="workflow-autosave-status"
          >
            {autosaveNote}
          </span>
        ) : null}
        <Button
          type="button"
          onClick={handleRun}
          disabled={running || saving || historicalView}
        >
          {running ? "Executing..." : "Execute"}
        </Button>
        {onPublish && (
          <Button
            type="button"
            variant={workflowStatus === "active" ? "secondary" : "default"}
            disabled={
              publishing ||
              saving ||
              workflowStatus === "active" ||
              historicalView
            }
            onClick={() => void handlePublish()}
            title={
              hasScheduleTrigger
                ? "Publish to enable automatic schedule runs"
                : "Mark workflow as active"
            }
          >
            {publishing
              ? "Publishing..."
              : workflowStatus === "active"
                ? "Published"
                : "Publish"}
          </Button>
        )}
        <div className="flex items-center gap-1 rounded-lg border bg-card p-0.5">
          <Button
            type="button"
            size="sm"
            variant={rightPanel === "library" ? "secondary" : "ghost"}
            className="h-8 gap-1.5"
            onClick={() => togglePanel("library")}
            title="Node Library"
          >
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">Nodes</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 gap-1.5"
                title="More actions"
              >
                <MoreHorizontal className="h-4 w-4" />
                <span className="hidden sm:inline">More</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem
                onSelect={() => {
                  tidyWorkflow();
                }}
              >
                <LayoutGrid className="mr-2 h-4 w-4" />
                Tidy layout
              </DropdownMenuItem>
              {workflowId && workspaceId && (
                <DropdownMenuItem
                  disabled={historicalView}
                  onSelect={() => setSettingsOpen(true)}
                >
                  <Settings2 className="mr-2 h-4 w-4" />
                  Workflow settings
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onSelect={() => setResultsDialogOpen(true)}
              >
                <CircleDot className="mr-2 h-4 w-4" />
                Results
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {workspaceId ? (
                <DropdownMenuItem
                  disabled={historicalView}
                  onSelect={() => setImportOpen(true)}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  Import Workflow
                </DropdownMenuItem>
              ) : null}
              {workflowId ? (
                <DropdownMenuItem
                  onSelect={() => {
                    void (async () => {
                      try {
                        const pkg = await workflowsApi.exportNative(workflowId);
                        const blob = new Blob(
                          [JSON.stringify(pkg, null, 2)],
                          { type: "application/json" }
                        );
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `${(name || "workflow").replace(/[^\w.-]+/g, "_")}.opsai.json`;
                        a.click();
                        URL.revokeObjectURL(url);
                        toast.success("Exported OpsAi workflow JSON");
                      } catch (err) {
                        toast.error(
                          err instanceof Error
                            ? err.message
                            : "Export failed"
                        );
                      }
                    })();
                  }}
                >
                  <Download className="mr-2 h-4 w-4" />
                  Export Workflow
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  if (selectedId) openNodeDialog();
                  else toast.message("Select a node on the canvas first");
                }}
              >
                <PanelRight className="mr-2 h-4 w-4" />
                Edit selected node
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {(hasManualTrigger || hasScheduleTrigger) && (
        <div className="rounded-lg border bg-muted/20 px-3 py-2">
          <Label className="text-xs">
            {hasManualTrigger ? "Run input (for manual trigger)" : "Optional run context"}
          </Label>
          <Textarea
            value={runInput}
            onChange={(e) => setRunInput(e.target.value)}
            rows={2}
            className="mt-1.5 min-h-[52px] resize-y bg-background text-xs"
            placeholder='Message for AI steps — e.g. "Summarize top rows"'
          />
          {hasScheduleTrigger && workflowStatus !== "active" && (
            <p className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-300">
              Schedule runs automatically only after you Publish. Use Execute for a manual test run.
            </p>
          )}
        </div>
      )}

      {isSimplePassThrough && (
        <div
          className={cn(
            workflowAlertPanel("warning"),
            "flex flex-wrap items-center justify-between gap-3"
          )}
        >
          <div>
            <span className="font-medium">This only passes input through.</span>{" "}
            <span className="opacity-80">
              Insert an AI step (or a Bot node to use a Keyword Assistant) for
              a real answer.
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              insertAiBetween();
              openNodeDialog();
            }}
          >
            Insert AI node
          </Button>
        </div>
      )}

      {(localError || (latestRun?.status === "failed" && latestRun.error)) &&
        !resultsDialogOpen && (
          <div className={workflowAlertPanel("error")}>
            <div className="flex flex-wrap items-center gap-2">
              <span className={workflowAlertBadge("error")}>Error</span>
              {(localErrorNodeId ||
                latestRun?.steps?.find((s) => s.status === "failed")
                  ?.nodeId) && (
                <button
                  type="button"
                  className="text-xs font-medium underline underline-offset-2 hover:opacity-80"
                  onClick={() => {
                    const id =
                      localErrorNodeId ||
                      latestRun?.steps?.find((s) => s.status === "failed")
                        ?.nodeId;
                    if (id) setSelected(id);
                  }}
                >
                  Failed node:{" "}
                  {String(
                    nodes.find((n) => n.id === localErrorNodeId)?.data?.label ||
                      latestRun?.steps?.find((s) => s.status === "failed")
                        ?.nodeId ||
                      localErrorNodeId ||
                      "unknown"
                  )}
                </button>
              )}
            </div>
            <div className="mt-1 whitespace-pre-wrap">
              {localError || latestRun?.error}
            </div>
          </div>
        )}

      <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg border bg-background">
        <WorkflowCanvasProvider value={canvasActions}>
        <div className="workflow-canvas-shell absolute inset-0">
          <ReactFlow
            nodes={nodes.map((n) => ({
              ...n,
              selected: selectedIds.has(n.id),
            }))}
            edges={flowEdges}
            onNodesChange={(changes) => {
              const removedIds = changes
                .filter(
                  (c): c is { type: "remove"; id: string } => c.type === "remove"
                )
                .map((c) => c.id);
              if (removedIds.length > 0) {
                const removedNodes = nodes.filter((n) =>
                  removedIds.includes(n.id)
                );
                const remaining = nodes.filter(
                  (n) => !removedIds.includes(n.id)
                );
                void removeOrphanedNodeCredentials(removedNodes, remaining);
              }
              const dragStarting = changes.some(
                (c) => c.type === "position" && c.dragging === true
              );
              const dragEnded = changes.some(
                (c) => c.type === "position" && c.dragging === false
              );
              // Snapshot once at drag start so Undo restores pre-move positions.
              if (dragStarting && !historyPushedRef.current) {
                pushHistory("Move node");
                configHistoryArmedRef.current = false;
                historyPushedRef.current = true;
              }
              if (dragEnded) {
                historyPushedRef.current = false;
              }
              onNodesChange(changes);
            }}
            onEdgesChange={onEdgesChange}
            onReconnect={onReconnect}
            edgesReconnectable
            reconnectRadius={24}
            onConnect={(c) => {
              if (!isValidWorkflowConnection(c, nodes, edges)) {
                toast.error(getConnectionRejectMessage(c, nodes, edges));
                return;
              }
              pushHistory("Add connection");
              configHistoryArmedRef.current = false;
              onConnect(c);
              if (c.target) {
                void invalidateEditorCache({
                  type: "edge",
                  targetNodeId: c.target,
                });
              }
            }}
            onSelectionChange={onSelectionChange}
            onEdgeClick={(_e, edge) => {
              setSelectedEdgeId(edge.id);
              setSelectedIds(new Set());
            }}
            onEdgeContextMenu={(e, edge) => {
              e.preventDefault();
              setSelectedEdgeId(edge.id);
            }}
            isValidConnection={(c) =>
              isValidWorkflowConnection(
                {
                  source: c.source ?? "",
                  target: c.target ?? "",
                  sourceHandle: c.sourceHandle ?? null,
                  targetHandle: c.targetHandle ?? null,
                },
                nodes,
                edges
              )
            }
            connectionRadius={28}
            snapToGrid
            snapGrid={[18, 18]}
            onNodeClick={(_e, node) => {
              setSelectedEdgeId(null);
              setSelected(node.id);
              openNodeDialog();
            }}
            onPaneClick={() => {
              setSelectedIds(new Set());
              setSelectedEdgeId(null);
            }}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            defaultEdgeOptions={defaultEdgeOptions}
            fitView
            deleteKeyCode={null}
            multiSelectionKeyCode="Shift"
            selectionOnDrag
            panOnDrag={[1, 2]}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={18} size={1} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable />
          </ReactFlow>
        </div>
        </WorkflowCanvasProvider>

        {/* Floating open control when panels closed (mobile-friendly) */}
        {rightPanel == null && (
          <Button
            type="button"
            className="absolute bottom-4 right-4 z-20 gap-1.5 shadow-lg sm:hidden"
            onClick={() => setRightPanel("library")}
          >
            <Plus className="h-4 w-4" />
            Nodes
          </Button>
        )}

        {workflowId ? (
          <WorkflowCopilotButton
            buttonRef={copilotButtonRef}
            open={rightPanel === "copilot"}
            attention={latestRun?.status === "failed"}
            onToggle={() => {
              setRightPanel((prev) => {
                const next = prev === "copilot" ? null : "copilot";
                if (next === "copilot") {
                  setCopilotFocusToken((t) => t + 1);
                } else {
                  requestAnimationFrame(() => copilotButtonRef.current?.focus());
                }
                return next;
              });
            }}
          />
        ) : null}

        <NodeLibrarySidebar
          open={rightPanel === "library"}
          onClose={() => setRightPanel(null)}
          onAddLibraryNode={addLibraryNode}
          onApplyAiTemplate={applyAiTemplate}
          onApplyEmailTemplate={applyEmailTemplate}
        />

        {workflowId ? (
          <WorkflowCopilotDrawer
            open={rightPanel === "copilot"}
            onClose={() => {
              setRightPanel(null);
              requestAnimationFrame(() => copilotButtonRef.current?.focus());
            }}
            workflowId={workflowId}
            workflowName={name}
            workspaceId={workspaceId}
            buildDefinition={buildDefinition}
            selectedNodeId={selectedId}
            selectedNodeLabel={
              selectedId
                ? String(
                    nodes.find((n) => n.id === selectedId)?.data?.label ||
                      selectedId
                  )
                : null
            }
            selectedNodeType={
              selectedId
                ? String(nodes.find((n) => n.id === selectedId)?.type || "")
                : null
            }
            onClearSelection={() => setSelected(null)}
            viewRunId={viewRunId}
            latestRun={latestRun}
            setNodes={setNodes}
            setEdges={setEdges}
            pushHistory={(n, e) => history.pushTransaction(n, e)}
            getNodes={() => nodes}
            getEdges={() => edges}
            composerFocusToken={copilotFocusToken}
          />
        ) : null}
      </div>

      <WorkflowResultsDialog
        open={resultsDialogOpen}
        onOpenChange={setResultsDialogOpen}
        latestRun={latestRun}
        definition={buildDefinition()}
        errorRouting={errorRouting}
        formatStepOutput={formatStepOutput}
        onSelectStepNode={(nodeId) => {
          setSelected(nodeId);
          setResultsDialogOpen(false);
          openNodeDialog();
        }}
        onTogglePin={togglePin}
        isPinned={(nodeId) =>
          Boolean(
            (nodes.find((n) => n.id === nodeId)?.data as WorkflowNodeData)
              ?.pinned
          )
        }
        onResumeRun={onResumeRun}
        resuming={resuming}
      />

      <WorkflowNodeDialog
        open={nodeDialogOpen}
        onOpenChange={setNodeDialogOpen}
        selectedId={selectedNode?.id || null}
        selectedType={(selectedNode?.type as WorkflowNodeType) || null}
        selectedData={(selectedNode?.data as WorkflowNodeData) || null}
        onChange={updateSelectedData}
        onClear={clearSelected}
        onDelete={deleteSelected}
        runInput={runInput}
        onRunInputChange={setRunInput}
        workspaceId={workspaceId}
        workflowId={workflowId}
        definition={buildDefinition()}
        editorSession={editorSession}
        onEditorSessionChange={setEditorSession}
        latestRun={latestRun}
        onLatestRunChange={onLatestRunChange}
        errorRouting={errorRouting}
        onTogglePin={togglePin}
        workflowStatus={workflowStatus}
        onExecuteWorkflow={() => void handleRun()}
      />

      <NodePickerDialog
        open={pickerTarget != null}
        onOpenChange={(open) => {
          if (!open) setPickerTarget(null);
        }}
        title={
          pickerTarget?.kind === "insert"
            ? "Insert step on connection"
            : pickerTarget?.kind === "resource"
              ? pickerTarget.dataType === "ai-model"
                ? "Connect Chat Model"
                : pickerTarget.dataType === "ai-tool"
                  ? "Connect Tool"
                  : "Connect AI resource"
              : "Add next step"
        }
        description={
          pickerTarget?.kind === "insert"
            ? "The new step will sit between the connected nodes."
            : pickerTarget?.kind === "resource"
              ? "Choose a resource provider. It will connect to this Agent automatically."
              : "A new branch will be created from this output."
        }
        excludeTriggers
        excludeAuxiliaryProviders={pickerTarget?.kind !== "resource"}
        requiredDataType={
          pickerTarget?.kind === "resource" ? pickerTarget.dataType : null
        }
        onPick={handlePickerPick}
      />

      {workflowId && workspaceId && (
        <WorkflowSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          workflowId={workflowId}
          workspaceId={workspaceId}
          errorWorkflowId={errorWorkflowId}
          description={description || ""}
          timezone={workflowSettings?.timezone || "UTC"}
          disabled={historicalView}
          onErrorWorkflowSaved={(nextId) => {
            onErrorWorkflowChange?.(nextId);
          }}
          onSaveGeneral={async ({ description: nextDesc, timezone }) => {
            const nextSettings = {
              ...(workflowSettings || {}),
              timezone: timezone || "UTC",
            };
            setWorkflowSettings(nextSettings);
            const def: WorkflowDefinition = {
              ...buildDefinition(),
              settings: nextSettings,
            };
            suppressDefinitionReset.current = true;
            try {
              if (onSaveWorkflowSettings) {
                await onSaveWorkflowSettings({
                  description: nextDesc,
                  timezone: nextSettings.timezone || "UTC",
                  definition: def,
                });
              } else {
                await onSave(def);
              }
              rememberSaved(def);
            } catch (error) {
              suppressDefinitionReset.current = false;
              throw error;
            }
          }}
        />
      )}

      {workspaceId ? (
        <WorkflowImportDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          workspaceId={workspaceId}
        />
      ) : null}

      {selectedEdgeId && (
        <div className="fixed bottom-20 left-1/2 z-50 flex -translate-x-1/2 gap-2 rounded-lg border bg-card p-2 shadow-lg">
          <span className="self-center text-xs text-muted-foreground">
            Connection selected
          </span>
          {!isAuxiliaryEdge(
            edges.find((e) => e.id === selectedEdgeId) || {
              source: "",
              target: "",
            },
            nodes
          ) && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() =>
                setPickerTarget({ kind: "insert", edgeId: selectedEdgeId })
              }
            >
              Insert step
            </Button>
          )}
          <Button
            size="sm"
            variant="destructive"
            className="h-7 text-xs"
            onClick={() => deleteEdge(selectedEdgeId)}
          >
            Delete connection
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() => setSelectedEdgeId(null)}
          >
            Cancel
          </Button>
        </div>
      )}

      {renameNodeId && (
        <div className="fixed left-1/2 top-24 z-50 w-80 -translate-x-1/2 rounded-lg border bg-card p-3 shadow-lg">
          <Label className="text-xs">
            {nodes.find((n) => n.id === renameNodeId)?.type === "aiAgent"
              ? "Name this Basic AI Agent"
              : "Rename node"}
          </Label>
          <Input
            autoFocus
            className="mt-1 h-8"
            value={renameDraft}
            placeholder="e.g. Summarize leads"
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitRename(renameNodeId);
              }
              if (e.key === "Escape") {
                setRenameNodeId(null);
                setRenameOpensDialog(false);
              }
            }}
          />
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="text-[10px] leading-snug text-muted-foreground">
              Name it before adding the next step.
            </p>
            <Button
              type="button"
              size="sm"
              className="h-7 shrink-0 text-xs"
              onClick={() => commitRename(renameNodeId)}
            >
              Continue
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
