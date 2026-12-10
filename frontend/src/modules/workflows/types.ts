export type WorkflowStatus = "draft" | "active" | "archived";
export type WorkflowRunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled";

export type WorkflowNodeType =
  | "trigger"
  | "schedule"
  | "webhook"
  | "workflowTrigger"
  | "errorTrigger"
  | "ai"
  | "bot"
  | "http"
  | "condition"
  | "switch"
  | "set"
  | "splitOut"
  | "filter"
  | "limit"
  | "sort"
  | "removeDuplicates"
  | "aggregate"
  | "merge"
  | "code"
  | "document"
  | "spreadsheet"
  | "email"
  | "result"
  | "wait"
  | "executeWorkflow"
  | "loop"
  | "noop"
  | "integration"
  | "migrationUnsupported"
  // Part 12A typed-port fixtures (internal / test only)
  | "aiModelProviderTest"
  | "aiToolProviderTest"
  | "aiMemoryProviderTest"
  | "aiAgentTest"
  // Part 12B runtime
  | "aiAgent"
  | "aiChatModel"
  | "aiCalculatorTool"
  | "aiHttpTool"
  | "gscMcpTool"
  | "ga4McpTool"
  | "mcpDynamicTool"
  | "googleAdsMcpTool"
  | "metaAdsMcpTool"
  | "instagramMcpTool"
  | "respondToWebhook"
  | "googleSearchConsole"
  | "gscMcp"
  | "googleAnalytics"
  | "googleAds"
  | "metaAds"
  | "instagram"
  | "facebookPage"
  | "linkedinLeadDiscovery"
  | "metaLeadDiscovery"
  | "xLeadDiscovery"
  | "dataEnrichment"
  | "gmail"
  | "gmailTrigger"
  | "googleSheets"
  | "aiGenerate"
  | "xlsxBuilder";

export interface WorkflowSetMapping {
  key: string;
  value: string;
}

/** n8n-aligned discriminator; legacy alias `field` still accepted in engine */
export type ScheduleTriggerInterval =
  | "once"
  | "seconds"
  | "minutes"
  | "hours"
  | "days"
  | "weeks"
  | "months"
  | "cron";

/** @deprecated use ScheduleTriggerInterval */
export type ScheduleIntervalField = ScheduleTriggerInterval;

export interface ScheduleRule {
  /** Stable identity for scheduler registration */
  id?: string;
  /** n8n field name */
  triggerInterval?: ScheduleTriggerInterval;
  /** Legacy alias for triggerInterval */
  field?: ScheduleTriggerInterval;
  secondsInterval?: number;
  minutesInterval?: number;
  hoursInterval?: number;
  daysInterval?: number;
  weeksInterval?: number;
  monthsInterval?: number;
  /** Legacy alias — maps to *Interval fields by triggerInterval */
  every?: number;
  /** Weekday indices 0=Sun … 6=Sat */
  triggerAtDay?: number[];
  triggerAtHour?: number;
  triggerAtMinute?: number;
  /** Day of month for monthly rules (1–31); skip month if day absent */
  triggerAtDayOfMonth?: number;
  /** Raw cron when triggerInterval === "cron" */
  cronExpression?: string;
  /** Legacy alias */
  expression?: string;
  /** Local ISO datetime for triggerInterval === "once" (interpreted in node timezone) */
  runAt?: string;
  /** ISO anchor for every-N-weeks/months/days recurrence phase */
  recurrenceAnchor?: string;
}

/** n8n-aligned pairedItem — drives {{steps.*}} thread-walk */
export type WorkflowPairedItem =
  | number
  | { item: number; input?: number }
  | Array<{ item: number; input?: number }>;

export interface WorkflowItem {
  json: Record<string, unknown>;
  binary?: Record<string, unknown>;
  pairedItem?: WorkflowPairedItem;
}

export interface WorkflowEditorOccurrence {
  runIndex: number;
  status?: string;
  items?: WorkflowItem[];
  output?: unknown;
  portOutputs?: Record<string, WorkflowItem[]>;
  inputSources?: Record<string, unknown> | null;
  error?: string | null;
  executionContext?: {
    loopNodeId?: string;
    iterationIndex?: number;
    phase?: string;
    batchStart?: number;
    batchEnd?: number;
  } | null;
  startedAt?: string | null;
  completedAt?: string | null;
  executionTimeMs?: number;
}

export interface WorkflowEditorNodeResult {
  nodeId: string;
  status: "succeeded" | "failed" | "skipped" | "running";
  output?: unknown;
  items?: WorkflowItem[];
  portOutputs?: Record<string, WorkflowItem[]>;
  error?: string | null;
  executionTimeMs?: number;
  cacheState?: "clean" | "dirty" | "pinned";
  executionSignature?: string;
  cached?: boolean;
  /** Latest occurrence index (compat). */
  executionIndex?: number;
  /** When this result was last written (editor session / resolver freshness). */
  updatedAt?: string;
  /** Full occurrence history when a node ran more than once (Loop body / Loop). */
  occurrences?: WorkflowEditorOccurrence[];
}

export interface WorkflowEditorDirtyNode {
  dirty: boolean;
  reason?: string;
  since?: string;
}

export interface WorkflowEditorSession {
  workflowId: string;
  input: Record<string, unknown>;
  nodeResults: Record<string, WorkflowEditorNodeResult>;
  dirtyNodes?: Record<string, WorkflowEditorDirtyNode>;
  updatedAt: string;
}

export type EditorInvalidationEvent =
  | { type: "params" | "disabled"; nodeId: string }
  | {
      type: "pin";
      nodeId: string;
      unpinned?: boolean;
      pinContentChanged?: boolean;
    }
  | {
      type: "edge";
      targetNodeId: string;
      previousTarget?: string;
      sourceNodeId?: string;
      sourceHandle?: string | null;
      targetHandle?: string | null;
    }
  | {
      type: "edge_reconnect";
      edgeId: string;
      previous: {
        source: string;
        target: string;
        sourceHandle?: string | null;
        targetHandle?: string | null;
      };
      current: {
        source: string;
        target: string;
        sourceHandle?: string | null;
        targetHandle?: string | null;
      };
    }
  | { type: "delete"; nodeId: string }
  | {
      type: "insert_node";
      newNodeId: string;
      downstreamTargets: string[];
    };

export type WorkflowCredentialType =
  | "bearer"
  | "api_key_header"
  | "basic"
  | "query_param"
  | "google_gsc"
  | "google_ga4"
  | "google_gmail"
  | "google_sheets"
  | "google_ads"
  | "oauth2"
  | "meta_ads"
  | "instagram"
  | "facebook_page"
  | "apify"
  | "perigon"
  | "apollo"
  | "hunter";

export interface WorkflowCredential {
  id: string;
  workspaceId: string;
  name: string;
  type: WorkflowCredentialType;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  connected?: boolean;
  sharing?: string;
  sharingLabel?: string;
  oauthAppMode?: string;
  accountEmail?: string;
  /** When set, this Google connection is limited to one workflow. */
  workflowId?: string;
  metaDisplayName?: string;
  metaUserId?: string;
  expiresAt?: string;
  reconnectRequired?: boolean;
  reconnectSoon?: boolean;
  selectedAdAccountId?: string;
  /** Facebook Page Native — selected organic Page id */
  selectedPageId?: string;
  pages?: Array<{
    pageId: string;
    pageName?: string;
    category?: string;
    username?: string;
    link?: string;
  }>;
  instagramUserId?: string;
  username?: string;
  accountType?: string;
  profilePictureUrl?: string;
  missingPermissions?: string[];
  grantedPermissions?: string[];
}

export type WorkflowCredentialSecret = Record<string, string>;

export const CREDENTIAL_TYPE_FIELDS: Record<
  WorkflowCredentialType,
  {
    label: string;
    /** Author-facing account field when this type is used alone (native Google nodes). */
    accountLabel?: string;
    /** Primary connect CTA — opens the predefined Google credential modal. */
    connectAction?: string;
    /** Additional-account CTA for Google products. */
    connectAnotherAction?: string;
    fields: { key: string; label: string; secret?: boolean }[];
    oauth?: boolean;
  }
> = {
  bearer: {
    label: "Bearer token",
    fields: [{ key: "token", label: "Token", secret: true }],
  },
  api_key_header: {
    label: "API key in a header",
    fields: [
      { key: "headerName", label: "Header name" },
      { key: "value", label: "API key", secret: true },
    ],
  },
  basic: {
    label: "Basic auth",
    fields: [
      { key: "username", label: "Username" },
      { key: "password", label: "Password", secret: true },
    ],
  },
  query_param: {
    label: "API key in the query string",
    fields: [
      { key: "paramName", label: "Parameter name" },
      { key: "value", label: "API key", secret: true },
    ],
  },
  google_gsc: {
    label: "Google Search Console",
    accountLabel: "Google Search Console Account",
    connectAction: "Connect Google Search Console",
    connectAnotherAction: "Connect another Search Console account",
    fields: [],
    oauth: true,
  },
  google_ga4: {
    label: "Google Analytics",
    accountLabel: "Google Analytics Account",
    connectAction: "Connect Google Analytics",
    connectAnotherAction: "Connect another Analytics account",
    fields: [],
    oauth: true,
  },
  google_gmail: {
    label: "Gmail",
    accountLabel: "Gmail Account",
    connectAction: "Connect Gmail",
    connectAnotherAction: "Connect another Gmail account",
    fields: [],
    oauth: true,
  },
  google_sheets: {
    label: "Google Sheets",
    accountLabel: "Google Sheets Account",
    connectAction: "Connect Google Sheets",
    connectAnotherAction: "Connect another Sheets account",
    fields: [],
    oauth: true,
  },
  google_ads: {
    label: "Google Ads",
    accountLabel: "Google Ads Account",
    connectAction: "Connect Google Ads",
    connectAnotherAction: "Connect another Google Ads account",
    fields: [],
    oauth: true,
  },
  oauth2: {
    label: "OAuth2",
    fields: [{ key: "clientSecret", label: "Client Secret", secret: true }],
  },
  meta_ads: {
    label: "Meta Ads",
    accountLabel: "Meta Ads Account",
    connectAction: "Connect with Meta",
    fields: [],
  },
  instagram: {
    label: "Instagram",
    accountLabel: "Instagram Account",
    connectAction: "Connect Instagram",
    connectAnotherAction: "Connect other account",
    fields: [],
    oauth: true,
  },
  facebook_page: {
    label: "Facebook Page",
    accountLabel: "Facebook Page Account",
    connectAction: "Connect Facebook",
    connectAnotherAction: "Connect Another",
    fields: [],
    oauth: true,
  },
  apify: {
    label: "Apify",
    accountLabel: "Apify Account",
    connectAction: "Add Apify API token",
    fields: [{ key: "apiToken", label: "API token", secret: true }],
  },
  perigon: {
    label: "Perigon",
    accountLabel: "Perigon Account",
    connectAction: "Add Perigon API key",
    fields: [{ key: "apiKey", label: "API key", secret: true }],
  },
  apollo: {
    label: "Apollo.ai",
    accountLabel: "Apollo Account",
    connectAction: "Add Apollo API key",
    fields: [{ key: "apiKey", label: "API key", secret: true }],
  },
  hunter: {
    label: "Hunter.io",
    accountLabel: "Hunter Account",
    connectAction: "Add Hunter API key",
    fields: [{ key: "apiKey", label: "API key", secret: true }],
  },
};

export type WorkflowOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "is_empty"
  | "is_not_empty"
  | "regex"
  | "truthy"
  | "is_false"
  | "is_not_false";

/** Operators that ignore the right-hand operand. */
export const UNARY_OPERATORS: WorkflowOperator[] = [
  "is_empty",
  "is_not_empty",
  "truthy",
  "is_false",
  "is_not_false",
];

export const OPERATOR_LABELS: Record<WorkflowOperator, string> = {
  equals: "equals",
  not_equals: "not equals",
  contains: "contains",
  not_contains: "does not contain",
  gt: "greater than (number)",
  gte: "greater or equal (number)",
  lt: "less than (number)",
  lte: "less or equal (number)",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  regex: "matches regex",
  truthy: "is truthy",
  is_false: "is false",
  is_not_false: "is not false",
};

export interface WorkflowNodeData {
  label?: string;
  nodeType?: WorkflowNodeType;
  /** UI-only: prompt rename after adding Basic AI Agent before next step */
  needsNaming?: boolean;
  /** Library catalog metadata */
  libraryId?: string;
  libraryCategory?: string;
  libraryProvider?: string;
  available?: boolean;
  /** AI */
  prompt?: string;
  systemPrompt?: string;
  provider?: string;
  model?: string;
  assistantId?: string;
  assistantName?: string;
  outputFormat?: string;
  temperature?: number;
  maxTokens?: number;
  /** Dynamic MCP tool */
  toolId?: string;
  params?: Record<string, unknown>;
  /** Google Ads MCP Tools — existing googleAds node that supplies account context */
  googleAdsSourceNodeId?: string;
  /** Instagram MCP Tools — existing instagram node that supplies account context */
  instagramSourceNodeId?: string;
  /** Meta Ads MCP Tools — existing metaAds node that supplies account context */
  metaAdsSourceNodeId?: string;
  /** Never persisted on MCP nodes — stripped on save/emit */
  accessToken?: string;
  /** HTTP */
  url?: string;
  method?: string;
  body?: string;
  /** Condition */
  left?: string;
  right?: string;
  operator?: WorkflowOperator;
  /** Switch */
  rules?: Array<{
    id?: string;
    left?: string;
    operator?: WorkflowOperator;
    right?: string;
    label?: string;
  }>;
  routingMode?: "firstMatch" | "allMatches";
  enableFallback?: boolean;
  pinnedPortOutputs?: Record<string, WorkflowItem[]>;
  /** Result */
  mapFrom?: string;
  /** Schedule */
  cron?: string;
  timezone?: string;
  scheduleRules?: ScheduleRule[];
  /** Node state */
  disabled?: boolean;
  alwaysOutputData?: boolean;
  executeOnce?: boolean;
  notes?: string;
  notesInFlow?: boolean;
  /** Webhook */
  webhookPath?: string;
  /** Email */
  to?: string;
  subject?: string;
  emailBody?: string;
  /** Set / transform */
  mappings?: WorkflowSetMapping[];
  /** Item nodes (Split Out, Filter, Sort, Aggregate, ...) */
  fieldName?: string;
  maxItems?: number;
  keep?: "first" | "last";
  direction?: "asc" | "desc";
  operation?:
    | "count"
    | "sum"
    | "avg"
    | "min"
    | "max"
    | "concat"
    | "list"
    | "runReport"
    | "get_profile"
    | "list_media"
    | "get_media"
    | "account_insights"
    | "media_insights"
    | "publish_image"
    | "publish_carousel"
    | "publish_reel"
    | "publish_story"
    | "list_comments"
    | "list_replies"
    | "reply_comment"
    | "get"
    | "list"
    | "page"
    | "post"
    | "create_text_post"
    | "create_link_post"
    | "discover_by_category"
    | "discover_by_custom_keywords"
    | "search_posts"
    | "get_post_details"
    | "enrich_lead"
    | "enrich_person"
    | "enrich_company"
    | "find_work_email"
    | "verify_work_email"
    | "extract_requirement_details";
  /** Google Ads / Meta Ads / Instagram / Facebook Page */
  resource?: string;
  pageId?: string;
  postId?: string;
  insightsLevel?: string;
  insightsReport?: string;
  link?: string;
  /** LinkedIn Lead Discovery */
  dataProvider?: string;
  categoryIds?: string[];
  customKeywords?: string[];
  searchKeywords?: string[];
  additionalKeywords?: string[];
  excludeKeywords?: string[];
  excludeMatchMode?: "phrase" | "contains" | string;
  intentExpansion?: boolean;
  intentIds?: string[];
  keywordOverrides?: Record<string, string[]>;
  publicationPeriod?: string;
  sortBy?: string;
  qualificationMode?: string;
  dedupePolicy?: string;
  leadLimitMode?: string;
  searchStrategy?: string;
  geoMode?: string;
  priorityCountries?: string[];
  excludedBusinessMarkets?: string[];
  indiaSharePercent?: number;
  targetGenuineLeads?: number | null;
  enableExtendedPublicationWindow?: boolean;
  extendedPublicationPeriod?: string;
  /** Explicit Actor start cap; null uses computed default from Max Leads. */
  maxActorRequests?: number | null;
  maxResults?: number;
  maxQueries?: number;
  postUrl?: string;
  apifyCredentialId?: string;
  apifyBillingMode?: string;
  /** Meta Lead Discovery: facebook | instagram | both */
  metaPlatform?: string;
  /** OpsAi Native collection source */
  nativeSource?:
    | "perigon"
    | "authorized_feed"
    | "user_dataset"
    | "previous_node"
    | string;
  nativeFeedUrl?: string;
  nativeFeedCredentialId?: string;
  nativeDatasetJson?: string;
  datasetPosts?: Array<Record<string, unknown>>;
  perigonCredentialId?: string;
  /** Data Enrichment (M13.1) */
  selectedFields?: string[];
  inputMap?: Record<string, string>;
  enrichMissingOnly?: boolean;
  refreshExisting?: boolean;
  revealPersonalEmails?: boolean;
  revealPhoneNumber?: boolean;
  maxLeads?: number;
  maxExternalLookups?: number;
  cacheTtlHours?: number;
  apolloCredentialId?: string;
  hunterCredentialId?: string;
  /** Apify profile-detail depth: basic (default) | full */
  profileDepth?: string;
  /** inherit | independent — Apify credential from upstream discovery */
  apifyConnectionMode?: string;
  apifyInheritFromNodeId?: string;
  contentType?: string;
  authorTitle?: string;
  mediaId?: string;
  commentId?: string;
  message?: string;
  replyMessage?: string;
  mediaType?: string;
  insightsPreset?: string;
  mediaInsightsPreset?: string;
  metrics?: string[];
  period?: string;
  breakdown?: string;
  metricType?: string;
  since?: string;
  until?: string;
  imageUrl?: string;
  videoUrl?: string;
  mediaUrl?: string;
  coverUrl?: string;
  caption?: string;
  altText?: string;
  publishKey?: string;
  shareToFeed?: boolean;
  storyMediaType?: string;
  carouselItems?: unknown;
  reportType?: string;
  customerId?: string;
  loginCustomerId?: string;
  adAccountId?: string;
  /** Meta Ads paid media platform scope: all | facebook | instagram */
  platformScope?: string;
  platformBreakdown?: boolean;
  deliveryLevel?: string;
  objective?: string;
  effectiveStatus?: string;
  adSetId?: string;
  adId?: string;
  dateRange?: string;
  startDate?: string;
  endDate?: string;
  customStartDate?: string;
  customEndDate?: string;
  filters?: Record<string, unknown>;
  returnAll?: boolean;
  limit?: number;
  /** Instagram Media → List: Meta paging.cursors.after for the next page */
  after?: string;
  campaignStatus?: string;
  campaignId?: string;
  campaignName?: string;
  adGroupStatus?: string;
  adGroupId?: string;
  keywordStatus?: string;
  keywordText?: string;
  searchTerm?: string;
  device?: string;
  separator?: string;
  mode?: "append" | "combine" | "all" | "each";
  /** Code node */
  code?: string;
  timeoutMs?: number;
  /** HTTP auth, query and pagination */
  credentialId?: string;
  queryParams?: WorkflowSetMapping[];
  pageParam?: string;
  pageSizeParam?: string;
  pageSize?: number;
  maxPages?: number;
  itemsPath?: string;
  rateLimitRetries?: number;
  /** Development pinning */
  pinned?: boolean;
  pinnedOutput?: unknown;
  pinnedItems?: unknown[];
  /** Editor cache validity — set from editor session dirtyNodes */
  cacheDirty?: boolean;
  /** Failure handling */
  onError?: "stop" | "continue" | "route";
  retries?: number;
  retryDelayMs?: number;
  /** Document / Spreadsheet */
  documentId?: string;
  documentName?: string;
  sheetName?: string;
  hasHeader?: boolean;
  /** Google Sheets Native — universal column mapping (M10.3.18) */
  columnMappings?: Array<{
    header?: string;
    source?: "field" | "expression" | "static" | "blank" | string;
    path?: string;
    expression?: string;
    staticValue?: string;
    valueFormat?: "original" | "date_only" | "date_time" | string;
    datePattern?: string;
    timezone?: string;
  }>;
  mappingMode?: "automatic" | "manual" | string;
  autoCreateHeaders?: boolean;
  addMissingColumns?: boolean;
  overwriteEmptyOnUpdate?: boolean;
  matchColumn?: string;
  columnOrder?: string[];
  rowLimit?: number;
  /** Execute Workflow */
  workflowId?: string;
  workflowName?: string;
  [key: string]: unknown;
}

export interface WorkflowDefinition {
  version: number;
  settings?: {
    timezone?: string;
    executionOrder?: "v1";
  };
  nodes: Array<{
    id: string;
    type: WorkflowNodeType;
    position: { x: number; y: number };
    data?: WorkflowNodeData;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
  }>;
}

export interface Workflow {
  id: string;
  workspaceId: string;
  name: string;
  description?: string | null;
  definition: WorkflowDefinition;
  status: WorkflowStatus;
  /** Part 11B — configured Error Workflow (nullable). */
  errorWorkflowId?: string | null;
  /** Soft-deleted live definition (Part 10C.1 historical retention). */
  isDeleted?: boolean;
  deletedAt?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** Lightweight picker row from GET /workflows/callable-targets */
export interface WorkflowCallableTarget {
  id: string;
  name: string;
  status: WorkflowStatus;
  updatedAt: string;
  callable: boolean;
  isSelf: boolean;
  callability: {
    valid: boolean;
    errors: string[];
    workflowTriggerNodeId: string | null;
    resultNodeId: string | null;
  };
  disabledReason: string | null;
}

/** Lightweight picker row from GET /workflows/error-targets (Part 11B) */
export interface WorkflowErrorTarget {
  id: string;
  name: string;
  status: WorkflowStatus;
  updatedAt: string;
  validErrorWorkflow: boolean;
  isSelf: boolean;
  validation: {
    valid: boolean;
    errors: string[];
    errorTriggerNodeId: string | null;
  };
  disabledReason: string | null;
}

export interface WorkflowRunStepProgress {
  stage?: string;
  queriesPlanned?: number | null;
  queriesExecuted?: number | null;
  actorRequests?: number | null;
  rawPostsRetrieved?: number | null;
  genuineLeads?: number | null;
  stopReason?: string | null;
  estimatedCostUsd?: number | null;
  processed?: number;
  remaining?: number;
  enriched?: number;
  skipped?: number;
  failed?: number;
  [key: string]: unknown;
}

export interface WorkflowRunStep {
  id: string;
  runId: string;
  nodeId: string;
  /** Part 9A: which execution of this node within the run (0 = first). */
  executionIndex?: number;
  nodeType: string;
  status: string;
  input?: unknown;
  output?: unknown;
  error?: string | null;
  attempts?: number;
  startedAt?: string | null;
  finishedAt?: string | null;
  createdAt: string;
}

export interface WorkflowRunWaitInfo {
  resumeMode?: "time" | "manual" | "external" | null;
  resumeMechanism?: "time" | "manual" | "external" | null;
  signalledAt?: string | null;
  waitStatus?: string | null;
  /** Authorized getRun only — never from public APIs. */
  externalResumeToken?: string | null;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workspaceId?: string | null;
  /** Display name (live or historical). */
  workflowName?: string | null;
  workflowNameSnapshot?: string | null;
  workflowDeleted?: boolean;
  status: WorkflowRunStatus;
  input?: unknown;
  output?: unknown;
  error?: string | null;
  waitingNodeId?: string | null;
  waitingReason?: string | null;
  resumeAt?: string | null;
  parentRunId?: string | null;
  parentNodeId?: string | null;
  parentExecutionIndex?: number | null;
  rootRunId?: string | null;
  hasDefinitionSnapshot?: boolean;
  /** Present only when live workflow is soft-deleted — for historical canvas. */
  historicalDefinition?: WorkflowDefinition | null;
  isSubworkflow?: boolean;
  childRunCount?: number;
  /** Part 11C — this run created an Error Workflow dispatch. */
  hasErrorDispatch?: boolean;
  /** Part 11C — this run is an Error Workflow handler run. */
  isErrorHandler?: boolean;
  errorDispatchStatus?: string | null;
  errorRunId?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  createdBy: string;
  createdAt: string;
  steps?: WorkflowRunStep[];
  wait?: WorkflowRunWaitInfo | null;
}

/** Part 11C — safe Error Workflow routing lineage. */
export interface WorkflowErrorRoutingDispatch {
  id: string;
  status: string;
  outcomeCode?: string | null;
  errorWorkflowId?: string | null;
  sourceRunId: string;
  errorRunId?: string | null;
  createdAt?: string | null;
  dispatchedAt?: string | null;
  lastError?: string | null;
}

export interface WorkflowErrorRouting {
  role: "source" | "handler" | "none";
  dispatch: WorkflowErrorRoutingDispatch | null;
  sourceRun: WorkflowLineageRun | null;
  errorRun: WorkflowLineageRun | null;
  targetWorkflow: {
    id: string;
    name: string;
    deleted: boolean;
  } | null;
  openSourceRunPath?: string | null;
  openErrorRunPath?: string | null;
  openSourceWorkflowPath?: string | null;
  openErrorWorkflowPath?: string | null;
}

/** Part 10C — safe lineage node (no secrets / snapshots). */
export interface WorkflowLineageRun {
  runId: string;
  workflowId: string;
  workflowName: string;
  workflowDeleted?: boolean;
  status: string;
  waitingReason?: string | null;
  waitingNodeId?: string | null;
  resumeAt?: string | null;
  parentRunId?: string | null;
  parentNodeId?: string | null;
  parentExecutionIndex?: number | null;
  rootRunId?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  createdAt?: string | null;
  error?: string | null;
}

export interface WorkflowRunLineage {
  run: WorkflowLineageRun;
  ancestors: WorkflowLineageRun[];
  children: WorkflowLineageRun[];
  breadcrumb: Array<{
    runId: string;
    workflowId: string;
    workflowName: string;
    workflowDeleted?: boolean;
    status: string;
  }>;
  rootRunId: string;
}

export interface WorkflowChildInvocationSummary extends WorkflowLineageRun {
  parentRunId: string;
  parentNodeId: string;
  parentExecutionIndex: number;
  childWait?: {
    resumeMode?: string | null;
    waitStatus?: string | null;
    resumeAt?: string | null;
  } | null;
  openRunPath?: string | null;
  openWorkflowPath?: string | null;
}
