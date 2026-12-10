/**
 * Authoritative parameter definitions for all engine nodes.
 * Merged into NODE_CONTRACTS.params at module init (nodeContract.ts).
 *
 * Do NOT duplicate params, ports, settings, capabilities, or defaults in
 * NODE_CONTRACTS literals — those inline params are ignored after merge.
 * nodeRegistry.ts projects NODE_CONTRACTS; it is not a second definition system.
 */

import type { WorkflowNodeType } from "./types";
import { OPERATOR_LABELS } from "./types";
import type { ParamDescriptor } from "./nodeContract";
import {
  GA4_DIMENSION_OPTIONS,
  GA4_METRIC_OPTIONS,
} from "./ga4Catalog";
import {
  GA4_MCP_CAPABILITY_FILTERS,
  GA4_MCP_CAPABILITY_OPTIONS,
} from "./ga4McpCapabilities";

const operatorOptions = Object.entries(OPERATOR_LABELS).map(([value, name]) => ({
  name,
  value,
}));

const ga4MetricSchemaOptions = GA4_METRIC_OPTIONS.map((o) => ({
  name: o.name,
  value: o.value,
}));

const ga4DimensionSchemaOptions = GA4_DIMENSION_OPTIONS.map((o) => ({
  name: o.name,
  value: o.value,
}));

const HTTP_METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH"].map((m) => ({
  name: m,
  value: m,
}));

export const NODE_PARAMETER_SCHEMAS: Record<WorkflowNodeType, ParamDescriptor[]> =
  {
    trigger: [],

    schedule: [
      {
        name: "scheduleRules",
        displayName: "Trigger Rules",
        type: "fixedCollection",
        customRenderer: "scheduleRules",
        default: [],
      },
      {
        name: "timezone",
        displayName: "Timezone",
        type: "hidden",
        default: "UTC",
        expression: false,
      },
      {
        name: "cron",
        displayName: "Legacy cron",
        type: "hidden",
      },
    ],

    webhook: [
      { name: "webhookPath", displayName: "Path", type: "string", placeholder: "/hook" },
      {
        name: "method",
        displayName: "Method",
        type: "options",
        default: "POST",
        options: HTTP_METHODS,
      },
      {
        name: "responseMode",
        displayName: "Response mode",
        type: "options",
        default: "immediate",
        options: [
          { name: "Immediately", value: "immediate" },
          { name: "Using Respond to Webhook node", value: "respondNode" },
        ],
      },
      {
        name: "credentialId",
        displayName: "Authentication",
        type: "credential",
        customRenderer: "credential",
      },
    ],

    respondToWebhook: [
      {
        name: "statusCode",
        displayName: "Status code",
        type: "number",
        default: 200,
      },
      {
        name: "responseType",
        displayName: "Response type",
        type: "options",
        default: "json",
        options: [
          { name: "JSON", value: "json" },
          { name: "Text", value: "text" },
        ],
      },
      {
        name: "body",
        displayName: "Response body",
        type: "json",
        multiline: true,
        expression: true,
        default: '{\n  "ok": true\n}',
      },
      {
        name: "responseHeaders",
        displayName: "Headers",
        type: "fixedCollection",
        customRenderer: "queryParams",
        default: [],
        fields: [
          { name: "key", displayName: "Key", type: "string" },
          { name: "value", displayName: "Value", type: "string", expression: true },
        ],
      },
    ],

    workflowTrigger: [],

    errorTrigger: [],

    ai: [
      {
        name: "contextScope",
        displayName: "Context Scope",
        type: "options",
        default: "item",
        options: [
          {
            name: "Per Item",
            value: "item",
            description: "Run once for each incoming item",
          },
          {
            name: "Entire Dataset",
            value: "dataset",
            description: "Analyze all incoming items together once",
          },
        ],
        description:
          "Per Item: run once for each incoming item. Entire Dataset: analyze all incoming items together once.",
      },
      {
        name: "provider",
        displayName: "Provider",
        type: "options",
        default: "openai",
        options: [
          { name: "OpenAI", value: "openai" },
          { name: "DeepSeek", value: "deepseek" },
          { name: "Gemini", value: "gemini" },
        ],
      },
      {
        name: "model",
        displayName: "Model",
        type: "string",
        placeholder: "gpt-4o-mini",
      },
      {
        name: "systemPrompt",
        displayName: "Instructions",
        type: "string",
        multiline: true,
        expression: true,
        description:
          "Your task instructions for the AI. When upstream is GSC MCP Tools, evidence rules are applied automatically — they do not replace these instructions.",
      },
      {
        name: "prompt",
        displayName: "Workflow input",
        type: "string",
        multiline: true,
        default: "{{input}}",
        expression: true,
        required: true,
        description:
          "Upstream workflow data sent with the request. {{input}} resolves to connected node output (for example GSC MCP opportunities), not a second system prompt.",
      },
      {
        name: "outputFormat",
        displayName: "Output format",
        type: "options",
        default: "text",
        options: [
          { name: "Text", value: "text" },
          { name: "JSON (structured)", value: "json" },
        ],
      },
      {
        name: "temperature",
        displayName: "Temperature",
        type: "number",
        default: 0.7,
        min: 0,
        max: 2,
      },
      {
        name: "maxTokens",
        displayName: "Max Output Tokens",
        type: "number",
        default: 1200,
        min: 1,
        description:
          "Maximum number of tokens the AI can generate in its response.",
      },
    ],

    bot: [
      {
        name: "assistantId",
        displayName: "Keyword Assistant",
        type: "string",
        customRenderer: "botAssistant",
        required: true,
      },
      {
        name: "systemPrompt",
        displayName: "Extra instructions",
        type: "string",
        multiline: true,
        expression: true,
      },
      {
        name: "prompt",
        displayName: "User prompt",
        type: "string",
        multiline: true,
        default: "{{input}}",
        expression: true,
        required: true,
      },
      {
        name: "outputFormat",
        displayName: "Output format",
        type: "options",
        default: "text",
        options: [
          { name: "Text", value: "text" },
          { name: "JSON (structured)", value: "json" },
        ],
      },
    ],

    http: [
      {
        name: "method",
        displayName: "Method",
        type: "options",
        default: "GET",
        options: HTTP_METHODS.filter((m) => m.value !== "PATCH"),
      },
      {
        name: "url",
        displayName: "URL",
        type: "string",
        required: true,
        expression: true,
        placeholder: "https://api.example.com/...",
      },
      {
        name: "body",
        displayName: "Body",
        type: "json",
        multiline: true,
        expression: true,
      },
      {
        name: "httpAuth",
        displayName: "Authentication",
        type: "options",
        customRenderer: "httpAuth",
        default: "none",
      },
      {
        name: "httpAuthMode",
        displayName: "Authentication mode",
        type: "hidden",
        default: "none",
      },
      {
        name: "predefinedConnectionType",
        displayName: "Connection type",
        type: "hidden",
      },
      {
        name: "genericAuthType",
        displayName: "Authentication type",
        type: "hidden",
      },
      {
        name: "credentialId",
        displayName: "Connection",
        type: "hidden",
      },
      {
        name: "queryParams",
        displayName: "Query parameters",
        type: "fixedCollection",
        customRenderer: "queryParams",
        default: [],
        fields: [
          { name: "key", displayName: "Key", type: "string" },
          { name: "value", displayName: "Value", type: "string", expression: true },
        ],
      },
      {
        name: "pageParam",
        displayName: "Pagination",
        type: "string",
        customRenderer: "httpPagination",
      },
    ],

    condition: [
      {
        name: "left",
        displayName: "Left",
        type: "string",
        default: "{{input}}",
        expression: true,
        required: true,
      },
      {
        name: "operator",
        displayName: "Operator",
        type: "options",
        default: "equals",
        options: operatorOptions,
      },
      {
        name: "right",
        displayName: "Right",
        type: "string",
        expression: true,
        displayOptions: {
          hide: {
            operator: [
              "is_empty",
              "is_not_empty",
              "truthy",
              "is_false",
              "is_not_false",
            ],
          },
        },
      },
    ],

    switch: [
      {
        name: "routingMode",
        displayName: "Routing",
        type: "options",
        default: "firstMatch",
        options: [
          { name: "First matching rule", value: "firstMatch" },
          { name: "All matching rules", value: "allMatches" },
        ],
      },
      {
        name: "rules",
        displayName: "Rules",
        type: "fixedCollection",
        default: [],
        fields: [
          {
            name: "label",
            displayName: "Label",
            type: "string",
            placeholder: "Rule 1",
          },
          {
            name: "left",
            displayName: "Value",
            type: "string",
            expression: true,
            default: "{{item}}",
          },
          {
            name: "operator",
            displayName: "Operator",
            type: "options",
            default: "equals",
            options: operatorOptions,
          },
          {
            name: "right",
            displayName: "Compare to",
            type: "string",
            expression: true,
            displayOptions: {
              hide: {
                operator: [
              "is_empty",
              "is_not_empty",
              "truthy",
              "is_false",
              "is_not_false",
            ],
              },
            },
          },
        ],
      },
      {
        name: "enableFallback",
        displayName: "Enable fallback output",
        type: "boolean",
        default: true,
      },
    ],

    set: [
      {
        name: "mappings",
        displayName: "Fields to set",
        type: "fixedCollection",
        default: [],
        fields: [
          { name: "key", displayName: "Name", type: "string" },
          { name: "value", displayName: "Value", type: "string", expression: true },
        ],
      },
    ],

    splitOut: [
      {
        name: "fieldName",
        displayName: "Field to split (array)",
        type: "string",
        placeholder: "rows",
        expression: true,
      },
    ],

    filter: [
      {
        name: "fieldName",
        displayName: "Field",
        type: "string",
        placeholder: "clicks",
        expression: true,
      },
      {
        name: "operator",
        displayName: "Keep items where",
        type: "options",
        default: "is_not_empty",
        options: operatorOptions,
      },
      {
        name: "right",
        displayName: "Value",
        type: "string",
        expression: true,
        displayOptions: {
          hide: {
            operator: [
              "is_empty",
              "is_not_empty",
              "truthy",
              "is_false",
              "is_not_false",
            ],
          },
        },
      },
    ],

    limit: [
      {
        name: "maxItems",
        displayName: "Max items",
        type: "number",
        default: 10,
        min: 1,
      },
      {
        name: "keep",
        displayName: "Keep",
        type: "options",
        default: "first",
        options: [
          { name: "First items", value: "first" },
          { name: "Last items", value: "last" },
        ],
      },
    ],

    sort: [
      {
        name: "fieldName",
        displayName: "Sort by field",
        type: "string",
        placeholder: "clicks",
        expression: true,
        required: true,
      },
      {
        name: "direction",
        displayName: "Direction",
        type: "options",
        default: "desc",
        options: [
          { name: "Descending (high to low)", value: "desc" },
          { name: "Ascending (low to high)", value: "asc" },
        ],
      },
    ],

    removeDuplicates: [
      {
        name: "fieldName",
        displayName: "Compare field (optional)",
        type: "string",
        placeholder: "page",
        expression: true,
      },
    ],

    aggregate: [
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "count",
        options: [
          { name: "Count items", value: "count" },
          { name: "Sum", value: "sum" },
          { name: "Average", value: "avg" },
          { name: "Minimum", value: "min" },
          { name: "Maximum", value: "max" },
          { name: "Join into text", value: "concat" },
          { name: "Collect into a list", value: "list" },
        ],
      },
      {
        name: "fieldName",
        displayName: "Field",
        type: "string",
        expression: true,
        displayOptions: { hide: { operation: ["count"] } },
      },
      {
        name: "separator",
        displayName: "Separator",
        type: "string",
        default: ", ",
        displayOptions: { show: { operation: ["concat"] } },
      },
    ],

    merge: [
      {
        name: "numberOfInputs",
        displayName: "Number of Inputs",
        type: "options",
        default: 2,
        description:
          "How many input ports to show (2–10). Increase this before connecting a 3rd or 4th stream.",
        options: [
          { name: "2", value: 2 },
          { name: "3", value: 3 },
          { name: "4", value: 4 },
          { name: "5", value: 5 },
          { name: "6", value: 6 },
          { name: "7", value: 7 },
          { name: "8", value: 8 },
          { name: "9", value: 9 },
          { name: "10", value: 10 },
        ],
      },
      {
        name: "mode",
        displayName: "Mode",
        type: "options",
        default: "append",
        options: [
          { name: "Append — all items from all inputs", value: "append" },
          { name: "Combine by Position", value: "combineByPosition" },
          { name: "Combine by Key", value: "combineByKey" },
          { name: "Combine — merge fields into one item (legacy)", value: "combine" },
        ],
      },
      {
        name: "matchFields",
        displayName: "Match Fields",
        type: "collection",
        displayOptions: { show: { mode: ["combineByKey"] } },
        fields: [
          { name: "field1", displayName: "Input 1 Field", type: "string" },
          { name: "field2", displayName: "Input 2 Field", type: "string" },
        ],
      },
      {
        name: "joinMode",
        displayName: "Output",
        type: "options",
        default: "keepMatches",
        displayOptions: { show: { mode: ["combineByKey"] } },
        options: [
          { name: "Keep Matches", value: "keepMatches" },
          { name: "Keep Non-Matches", value: "keepNonMatches" },
          { name: "Enrich Input 1", value: "enrichInput1" },
        ],
      },
    ],

    code: [
      {
        name: "mode",
        displayName: "Mode",
        type: "options",
        default: "each",
        options: [
          { name: "Run once for all items", value: "all" },
          { name: "Run once for each item", value: "each" },
        ],
      },
      {
        name: "code",
        displayName: "JavaScript",
        type: "code",
        required: true,
        default:
          "// items = incoming rows, input = run input, steps = earlier outputs\nreturn items;",
      },
    ],

    document: [
      {
        name: "documentId",
        displayName: "Document",
        type: "string",
        customRenderer: "documentPicker",
        required: true,
      },
    ],

    spreadsheet: [
      {
        name: "documentId",
        displayName: "Spreadsheet file",
        type: "string",
        customRenderer: "spreadsheetPicker",
        required: true,
      },
      {
        name: "sheetName",
        displayName: "Sheet name",
        type: "string",
        placeholder: "Sheet1",
      },
      {
        name: "hasHeader",
        displayName: "First row is header",
        type: "boolean",
        default: true,
      },
      {
        name: "rowLimit",
        displayName: "Row limit",
        type: "number",
        min: 1,
      },
    ],

    email: [
      {
        name: "to",
        displayName: "To",
        type: "string",
        required: true,
        expression: true,
      },
      {
        name: "subject",
        displayName: "Subject",
        type: "string",
        required: true,
        expression: true,
      },
      {
        name: "emailBody",
        displayName: "Body",
        type: "string",
        multiline: true,
        expression: true,
        required: true,
      },
    ],

    result: [
      {
        name: "mapFrom",
        displayName: "Map from",
        type: "string",
        default: "{{input}}",
        expression: true,
      },
    ],

    wait: [
      {
        name: "resumeMode",
        displayName: "Resume mode",
        type: "options",
        default: "time",
        options: [
          { name: "Time", value: "time" },
          { name: "Manual", value: "manual" },
          { name: "External", value: "external" },
        ],
        description:
          "Time: wait until duration/datetime. Manual: authorized Resume. External: secure one-time token.",
      },
      {
        name: "waitAmount",
        displayName: "Wait for",
        type: "number",
        default: 5,
        min: 0,
        displayOptions: { show: { resumeMode: ["time"] } },
      },
      {
        name: "waitUnit",
        displayName: "Unit",
        type: "options",
        default: "minutes",
        options: [
          { name: "Seconds", value: "seconds" },
          { name: "Minutes", value: "minutes" },
          { name: "Hours", value: "hours" },
          { name: "Days", value: "days" },
        ],
        displayOptions: { show: { resumeMode: ["time"] } },
      },
      {
        name: "waitUntil",
        displayName: "Or wait until (ISO datetime)",
        type: "string",
        placeholder: "2026-09-02T15:00:00.000Z",
        description: "If set, overrides duration and waits until this absolute time.",
        displayOptions: { show: { resumeMode: ["time"] } },
      },
    ],

    executeWorkflow: [
      {
        name: "workflowId",
        displayName: "Workflow",
        type: "string",
        required: true,
        customRenderer: "workflowPicker",
      },
    ],

    loop: [
      {
        name: "batchSize",
        displayName: "Batch size",
        type: "number",
        default: 1,
        min: 1,
        description:
          "How many items to process per iteration (integer ≥ 1). Connect body output back to Continue.",
      },
    ],

    noop: [],

    integration: [],

    migrationUnsupported: [
      {
        name: "migrationReason",
        displayName: "Migration reason",
        type: "string",
      },
      {
        name: "sourceNodeType",
        displayName: "Source node type",
        type: "string",
      },
    ],

    aiModelProviderTest: [
      {
        name: "temperature",
        displayName: "Temperature",
        type: "number",
        default: 0.2,
      },
    ],
    aiToolProviderTest: [
      {
        name: "name",
        displayName: "Name",
        type: "string",
        default: "tool",
      },
    ],
    aiMemoryProviderTest: [
      {
        name: "sessionKey",
        displayName: "Session Key",
        type: "string",
      },
    ],
    aiAgentTest: [],

    aiAgent: [
      {
        name: "contextScope",
        displayName: "Context Scope",
        type: "options",
        default: "item",
        options: [
          {
            name: "Per Item",
            value: "item",
            description: "Run once for each incoming item",
          },
          {
            name: "Entire Dataset",
            value: "dataset",
            description: "Analyze all incoming items together once",
          },
        ],
        description:
          "Per Item: run once for each incoming item. Entire Dataset: analyze all incoming items together once.",
      },
      {
        name: "prompt",
        displayName: "Prompt",
        type: "string",
        expression: true,
        multiline: true,
        default: "{{item}}",
        description: "Resolved per input item via OpsAi expressions (item scope), or once against the dataset (dataset scope).",
      },
      {
        name: "systemInstruction",
        displayName: "System instruction",
        type: "string",
        expression: true,
        multiline: true,
        description: "Instructions that guide the Agent's behavior.",
      },
    ],

    aiChatModel: [
      {
        name: "provider",
        displayName: "Provider",
        type: "options",
        default: "openai",
        options: [
          { name: "OpenAI", value: "openai" },
          { name: "DeepSeek", value: "deepseek" },
          { name: "Gemini", value: "gemini" },
        ],
      },
      { name: "model", displayName: "Model", type: "string", default: "gpt-4o-mini" },
      {
        name: "temperature",
        displayName: "Temperature",
        type: "number",
        default: 0.4,
      },
      {
        name: "maxTokens",
        displayName: "Max Output Tokens",
        type: "number",
        default: 1200,
        min: 1,
        description:
          "Maximum number of tokens the AI can generate in its response.",
      },
    ],

    aiCalculatorTool: [
      {
        name: "toolNameNotice",
        displayName: "Tool name",
        type: "notice",
        description: "Tool name: calculator (fixed for this tool).",
      },
      {
        name: "toolName",
        displayName: "Tool name",
        type: "hidden",
        default: "calculator",
      },
      {
        name: "description",
        displayName: "Description",
        type: "string",
        default: "Add, subtract, multiply, or divide two numbers.",
      },
    ],

    aiHttpTool: [
      {
        name: "toolName",
        displayName: "Tool name",
        type: "string",
        required: true,
        default: "http_tool",
        placeholder: "lookup_customer",
        description: "Stable model-facing name (letters, numbers, underscore).",
      },
      {
        name: "description",
        displayName: "Description",
        type: "string",
        multiline: true,
        default: "Call a configured HTTP API.",
        description: "Tells the model when to use this tool.",
      },
      {
        name: "method",
        displayName: "Method",
        type: "options",
        default: "GET",
        options: HTTP_METHODS,
      },
      {
        name: "url",
        displayName: "URL",
        type: "string",
        required: true,
        placeholder: "https://api.example.com/customers/{{tool.id}}",
        description:
          "Author-configured URL. Use {{tool.argName}} for tool arguments only (not {{input}} / {{steps.*}}).",
      },
      {
        name: "credentialId",
        displayName: "Authentication",
        type: "credential",
        customRenderer: "credential",
      },
      {
        name: "queryParams",
        displayName: "Query parameters",
        type: "fixedCollection",
        customRenderer: "queryParams",
        default: [],
        fields: [
          { name: "key", displayName: "Key", type: "string" },
          {
            name: "value",
            displayName: "Value",
            type: "string",
            placeholder: "{{tool.id}}",
          },
        ],
      },
      {
        name: "headers",
        displayName: "Headers",
        type: "fixedCollection",
        customRenderer: "queryParams",
        default: [],
        fields: [
          { name: "key", displayName: "Key", type: "string" },
          { name: "value", displayName: "Value", type: "string" },
        ],
      },
      {
        name: "body",
        displayName: "Body",
        type: "json",
        multiline: true,
        placeholder: '{"id":"{{tool.id}}"}',
      },
      {
        name: "inputSchema",
        displayName: "Input schema",
        type: "json",
        multiline: true,
        default:
          '{\n  "type": "object",\n  "properties": {\n    "id": { "type": "string" }\n  },\n  "required": ["id"]\n}',
        description: "Provider-independent JSON Schema (type: object).",
      },
      {
        name: "timeoutMs",
        displayName: "Timeout (ms)",
        type: "number",
        default: 30000,
      },
      {
        name: "toolArgNotice",
        displayName: "Tool arguments",
        type: "notice",
        description:
          "Map tool-call args with {{tool.field}}. Method, URL host, and credentials are fixed by this node — the model cannot override them.",
      },
    ],

    gscMcpTool: [
      {
        name: "_upstreamNotice",
        displayName: "Upstream data",
        type: "notice",
        description:
          "Connect Google Search Console → this node. Auth and property selection stay on the GSC node. GSC MCP Tools only processes previous-node rows.",
      },
      {
        name: "capability",
        displayName: "Capabilities",
        type: "multiOptions",
        customRenderer: "capabilitySettings",
        default: ["ctr_opportunities"],
        description:
          "Select one or more intelligence/actions. Each selected capability runs independently on the same upstream GSC rows; configure filters from the settings table below.",
        options: [
          { name: "CTR opportunities", value: "ctr_opportunities" },
          { name: "Ranking opportunities", value: "ranking_opportunities" },
          { name: "Content decay", value: "content_decay" },
          { name: "Keyword cannibalization", value: "keyword_cannibalization" },
          { name: "Query gap analysis", value: "query_gap_analysis" },
          {
            name: "Page optimization suggestions",
            value: "page_optimization_suggestions",
          },
          { name: "Prepare sheet rows", value: "prepare_sheet_rows" },
          { name: "Prepare email digest", value: "prepare_email_digest" },
        ],
        typeOptions: {
          ctr_opportunities: [
            {
              name: "minImpressions",
              displayName: "Min impressions",
              type: "number",
              default: 50,
              description: "Ignore rows below this impression count.",
            },
            {
              name: "maxPosition",
              displayName: "Max position",
              type: "number",
              default: 20,
              description:
                "Only include rows ranking at this position or better (lower = better).",
            },
            {
              name: "minScore",
              displayName: "Min score",
              type: "number",
              default: 0,
              description: "Drop opportunities scoring below this threshold.",
            },
            {
              name: "limit",
              displayName: "Limit",
              type: "number",
              default: 50,
              description: "Max opportunities to return (0 = unlimited).",
            },
          ],
          ranking_opportunities: [
            {
              name: "rankingMinImpressions",
              displayName: "Min impressions",
              type: "number",
              default: 30,
            },
            {
              name: "minPosition",
              displayName: "Min position",
              type: "number",
              default: 5,
              description: "Start of the position range (inclusive).",
            },
            {
              name: "rankingMaxPosition",
              displayName: "Max position",
              type: "number",
              default: 20,
              description: "End of the position range (inclusive).",
            },
            {
              name: "rankingLimit",
              displayName: "Limit",
              type: "number",
              default: 50,
            },
          ],
          content_decay: [
            {
              name: "_decayComparisonNotice",
              displayName: "Content decay",
              type: "notice",
              description:
                "Previous period vs Current period. Supply previousRows (prior-period GSC rows) from an upstream GSC run. A single snapshot cannot establish decay.",
            },
            {
              name: "minPreviousImpressions",
              displayName: "Min previous impressions",
              type: "number",
              default: 50,
              description:
                "Ignore entities with fewer impressions in the previous period.",
            },
            {
              name: "minCurrentImpressions",
              displayName: "Min current impressions",
              type: "number",
              default: 20,
              description:
                "Ignore entities with fewer impressions in the current period.",
            },
            {
              name: "minClickDropPercent",
              displayName: "Min click drop %",
              type: "number",
              default: 20,
              description:
                "Minimum click decline % vs previous period (or use position worsening).",
            },
            {
              name: "minPositionWorsening",
              displayName: "Min position worsening",
              type: "number",
              default: 1,
              description:
                "Minimum increase in average position (worse rank) to count as decay.",
            },
            {
              name: "decayLimit",
              displayName: "Limit",
              type: "number",
              default: 50,
            },
          ],
          keyword_cannibalization: [
            {
              name: "minPages",
              displayName: "Minimum pages",
              type: "number",
              default: 2,
              description: "Minimum distinct URLs ranking for the same query.",
            },
            {
              name: "cannibalMinImpressions",
              displayName: "Minimum impressions",
              type: "number",
              default: 0,
            },
            {
              name: "cannibalLimit",
              displayName: "Limit",
              type: "number",
              default: 50,
            },
          ],
          query_gap_analysis: [
            {
              name: "_queryGapSectionNotice",
              displayName: "Query gap analysis",
              type: "notice",
              description:
                "Uses upstream GSC rows as-is for query-gap intelligence (no extra filters on this node).",
            },
          ],
          page_optimization_suggestions: [
            {
              name: "_pageOptSectionNotice",
              displayName: "Page optimization suggestions",
              type: "notice",
              description:
                "Uses upstream GSC rows as-is for page-optimization intelligence (no extra filters on this node).",
            },
          ],
          prepare_sheet_rows: [
            {
              name: "_sheetSectionNotice",
              displayName: "Prepare sheet rows",
              type: "notice",
              description:
                "Formats upstream opportunity rows for Google Sheets export.",
            },
          ],
          prepare_email_digest: [
            {
              name: "_emailSectionNotice",
              displayName: "Prepare email digest",
              type: "notice",
              description:
                "Formats upstream opportunity rows for an email digest.",
            },
          ],
        },
      },
    ],

    mcpDynamicTool: [
      {
        name: "provider",
        displayName: "Provider",
        type: "string",
        default: "",
        required: true,
        customRenderer: "mcpDynamicTool",
        description:
          "Provider, tool, account, and parameters. The tool list comes from the shared registry.",
      },
    ],

    googleAdsMcpTool: [
      {
        name: "toolId",
        displayName: "Tool",
        type: "string",
        default: "",
        required: true,
        customRenderer: "googleAdsMcpTool",
        description:
          "Google Ads tool and its parameters. Account context comes from a Google Ads node in this workflow.",
      },
    ],

    metaAdsMcpTool: [
      {
        name: "toolId",
        displayName: "Tool",
        type: "string",
        default: "",
        required: true,
        customRenderer: "metaAdsMcpTool",
        description:
          "Meta Ads tool and its parameters. Account context comes from a Meta Ads node in this workflow.",
      },
    ],

    instagramMcpTool: [
      {
        name: "toolId",
        displayName: "Tool",
        type: "string",
        default: "",
        required: true,
        customRenderer: "instagramMcpTool",
        description:
          "Instagram tool and its parameters. Account context comes from an Instagram node in this workflow.",
      },
    ],

    ga4McpTool: [
      {
        name: "_upstreamNotice",
        displayName: "Upstream data",
        type: "notice",
        description:
          "Connect Google Analytics → this node. Google connection, property, dates, dimensions and metrics stay on the Google Analytics node.",
      },
      {
        name: "capability",
        displayName: "Capabilities",
        type: "multiOptions",
        customRenderer: "capabilitySettings",
        default: [],
        required: true,
        description:
          "Select one or more GA4 capabilities. Each runs independently on the same upstream Google Analytics rows.",
        options: GA4_MCP_CAPABILITY_OPTIONS.map((o) => ({
          name: o.name,
          value: o.value,
          description: o.description,
        })),
        typeOptions: {
          engagement_opportunities:
            GA4_MCP_CAPABILITY_FILTERS.engagement_opportunities,
          landing_underperformance:
            GA4_MCP_CAPABILITY_FILTERS.landing_underperformance,
          acquisition_concentration:
            GA4_MCP_CAPABILITY_FILTERS.acquisition_concentration,
          page_performance: GA4_MCP_CAPABILITY_FILTERS.page_performance,
        },
      },
    ],

    googleSearchConsole: [
      {
        name: "credentialId",
        displayName: "Google Search Console Account",
        type: "credential",
        customRenderer: "credential",
        required: true,
        credentialTypes: ["google_gsc"],
      },
      {
        name: "siteUrl",
        displayName: "Site / Property",
        type: "string",
        required: true,
        expression: true,
        customRenderer: "resourceLocator",
        locatorKind: "gscSites",
        locatorModes: ["account", "manual", "expression"],
        locatorModeField: "siteUrlMode",
        placeholder: "https://example.com/ or sc-domain:example.com",
      },
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "getQueries",
        options: [
          { name: "Get Queries", value: "getQueries" },
          { name: "Get Pages", value: "getPages" },
        ],
      },
      {
        name: "dateRange",
        displayName: "Primary Date Range",
        type: "options",
        default: "last7days",
        options: [
          { name: "Today", value: "today" },
          { name: "Yesterday", value: "yesterday" },
          { name: "Last 7 days", value: "last7days" },
          { name: "Last 28 days", value: "last28days" },
          { name: "Last 30 days", value: "last30days" },
          { name: "Custom", value: "custom" },
        ],
      },
      {
        name: "startDate",
        displayName: "Primary Start Date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: {
          showAny: [
            { dateRange: ["custom"] },
            { comparisonEnabled: [true] },
          ],
        },
      },
      {
        name: "endDate",
        displayName: "Primary End Date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: {
          showAny: [
            { dateRange: ["custom"] },
            { comparisonEnabled: [true] },
          ],
        },
      },
      {
        name: "comparisonEnabled",
        displayName: "Compare Against",
        type: "boolean",
        default: false,
        description:
          "Fetch a second date range. Primary and comparison rows stay tagged separately (period=primary|comparison).",
      },
      {
        name: "comparisonStartDate",
        displayName: "Compare Against Start Date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: { show: { comparisonEnabled: [true] } },
      },
      {
        name: "comparisonEndDate",
        displayName: "Compare Against End Date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: { show: { comparisonEnabled: [true] } },
      },
      {
        name: "rowLimit",
        displayName: "Row limit",
        type: "number",
        default: 1000,
        max: 5000,
      },
      {
        name: "searchType",
        displayName: "Search type",
        type: "options",
        default: "web",
        options: [
          { name: "Web", value: "web" },
          { name: "Image", value: "image" },
          { name: "Video", value: "video" },
          { name: "News", value: "news" },
        ],
      },
      {
        name: "dataState",
        displayName: "Data state",
        type: "options",
        default: "final",
        options: [
          { name: "Final", value: "final" },
          { name: "All", value: "all" },
        ],
      },
    ],

    // Soft-deprecated: not in Node Library. MCP is Assistant / Agent / future intel only.
    gscMcp: [
      {
        name: "_deprecatedNotice",
        displayName: "Deprecated",
        type: "notice",
        description:
          "GSC MCP is not a user-facing workflow node. Use Google Search Console for analytics, or GSC MCP Tools on an AI Agent. Replace this node.",
      },
    ],

    googleAds: [
      {
        name: "credentialId",
        displayName: "Google Ads Account",
        type: "credential",
        customRenderer: "credential",
        required: true,
        credentialTypes: ["google_ads"],
      },
      {
        name: "resource",
        displayName: "Resource",
        type: "options",
        default: "report",
        options: [{ name: "Report", value: "report" }],
      },
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "runReport",
        options: [{ name: "Run Report", value: "runReport" }],
      },
      {
        name: "reportType",
        displayName: "Report",
        type: "options",
        default: "campaign_performance",
        required: true,
        options: [
          { name: "Campaign Performance", value: "campaign_performance" },
          { name: "Ad Group Performance", value: "ad_group_performance" },
          { name: "Keyword Performance", value: "keyword_performance" },
          { name: "Search Terms", value: "search_terms" },
          { name: "Device Performance", value: "device_performance" },
          { name: "Geographic Performance", value: "geographic_performance" },
          { name: "Conversion Performance", value: "conversion_performance" },
        ],
      },
      {
        name: "customerId",
        displayName: "Customer ID",
        type: "string",
        required: true,
        expression: true,
        placeholder: "1234567890",
        description: "10-digit Google Ads customer ID. Dashes are ignored.",
      },
      {
        name: "loginCustomerId",
        displayName: "Login customer ID",
        type: "string",
        expression: true,
        placeholder: "Manager account ID",
        description: "Optional manager account ID when access is through an MCC.",
      },
      {
        name: "dateRange",
        displayName: "Date range",
        type: "options",
        default: "last7days",
        options: [
          { name: "Today", value: "today" },
          { name: "Yesterday", value: "yesterday" },
          { name: "Last 7 days", value: "last7days" },
          { name: "Last 28 days", value: "last28days" },
          { name: "Last 30 days", value: "last30days" },
          { name: "Last calendar week", value: "lastCalendarWeek" },
          { name: "Last calendar month", value: "lastCalendarMonth" },
          { name: "Custom", value: "custom" },
        ],
      },
      {
        name: "startDate",
        displayName: "Start date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: { show: { dateRange: ["custom"] } },
      },
      {
        name: "endDate",
        displayName: "End date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: { show: { dateRange: ["custom"] } },
      },
      {
        name: "campaignStatus",
        displayName: "Campaign status",
        type: "options",
        default: "any",
        options: [
          { name: "Any", value: "any" },
          { name: "Enabled", value: "ENABLED" },
          { name: "Paused", value: "PAUSED" },
          { name: "Removed", value: "REMOVED" },
        ],
        displayOptions: {
          show: {
            reportType: [
              "campaign_performance",
              "ad_group_performance",
              "device_performance",
              "geographic_performance",
              "conversion_performance",
            ],
          },
        },
      },
      {
        name: "campaignId",
        displayName: "Campaign ID",
        type: "string",
        expression: true,
        displayOptions: {
          show: {
            reportType: [
              "campaign_performance",
              "ad_group_performance",
              "keyword_performance",
              "search_terms",
              "device_performance",
              "geographic_performance",
              "conversion_performance",
            ],
          },
        },
      },
      {
        name: "campaignName",
        displayName: "Campaign name contains",
        type: "string",
        expression: true,
        displayOptions: {
          show: {
            reportType: [
              "campaign_performance",
              "ad_group_performance",
              "device_performance",
            ],
          },
        },
      },
      {
        name: "adGroupStatus",
        displayName: "Ad group status",
        type: "options",
        default: "any",
        options: [
          { name: "Any", value: "any" },
          { name: "Enabled", value: "ENABLED" },
          { name: "Paused", value: "PAUSED" },
          { name: "Removed", value: "REMOVED" },
        ],
        displayOptions: {
          show: {
            reportType: ["ad_group_performance", "keyword_performance"],
          },
        },
      },
      {
        name: "adGroupId",
        displayName: "Ad group ID",
        type: "string",
        expression: true,
        displayOptions: {
          show: {
            reportType: [
              "ad_group_performance",
              "keyword_performance",
              "search_terms",
            ],
          },
        },
      },
      {
        name: "keywordStatus",
        displayName: "Keyword status",
        type: "options",
        default: "any",
        options: [
          { name: "Any", value: "any" },
          { name: "Enabled", value: "ENABLED" },
          { name: "Paused", value: "PAUSED" },
          { name: "Removed", value: "REMOVED" },
        ],
        displayOptions: { show: { reportType: ["keyword_performance"] } },
      },
      {
        name: "keywordText",
        displayName: "Keyword contains",
        type: "string",
        expression: true,
        displayOptions: { show: { reportType: ["keyword_performance"] } },
      },
      {
        name: "searchTerm",
        displayName: "Search term contains",
        type: "string",
        expression: true,
        displayOptions: { show: { reportType: ["search_terms"] } },
      },
      {
        name: "device",
        displayName: "Device",
        type: "options",
        default: "any",
        options: [
          { name: "Any", value: "any" },
          { name: "Mobile", value: "MOBILE" },
          { name: "Tablet", value: "TABLET" },
          { name: "Desktop", value: "DESKTOP" },
          { name: "Connected TV", value: "CONNECTED_TV" },
          { name: "Other", value: "OTHER" },
        ],
        displayOptions: { show: { reportType: ["device_performance"] } },
      },
      {
        name: "returnAll",
        displayName: "Return all",
        type: "boolean",
        default: false,
        description: "Pages through results up to the safety ceiling.",
      },
      {
        name: "limit",
        displayName: "Limit",
        type: "number",
        default: 100,
        min: 1,
        max: 10000,
        displayOptions: { hide: { returnAll: [true] } },
      },
    ],

    instagram: [
      {
        name: "credentialId",
        displayName: "Instagram Account",
        type: "credential",
        customRenderer: "credential",
        required: true,
        credentialTypes: ["instagram"],
      },
      {
        name: "resource",
        displayName: "Resource",
        type: "options",
        default: "account",
        options: [
          { name: "Account", value: "account" },
          { name: "Media", value: "media" },
          { name: "Insights", value: "insights" },
          { name: "Publishing", value: "publish" },
          { name: "Comments", value: "comments" },
        ],
      },
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "get_profile",
        options: [
          {
            name: "Get Profile",
            value: "get_profile",
            displayOptions: { show: { resource: ["account"] } },
          },
          {
            name: "List Media",
            value: "list_media",
            displayOptions: { show: { resource: ["media"] } },
          },
          {
            name: "Get Media",
            value: "get_media",
            displayOptions: { show: { resource: ["media"] } },
          },
          {
            name: "Account Insights",
            value: "account_insights",
            displayOptions: { show: { resource: ["insights"] } },
          },
          {
            name: "Media Insights",
            value: "media_insights",
            displayOptions: { show: { resource: ["insights"] } },
          },
          {
            name: "Publish Image",
            value: "publish_image",
            displayOptions: { show: { resource: ["publish"] } },
          },
          {
            name: "Publish Carousel",
            value: "publish_carousel",
            displayOptions: { show: { resource: ["publish"] } },
          },
          {
            name: "Publish Reel",
            value: "publish_reel",
            displayOptions: { show: { resource: ["publish"] } },
          },
          {
            name: "Publish Story",
            value: "publish_story",
            displayOptions: { show: { resource: ["publish"] } },
          },
          {
            name: "List Comments",
            value: "list_comments",
            displayOptions: { show: { resource: ["comments"] } },
          },
          {
            name: "List Replies",
            value: "list_replies",
            displayOptions: { show: { resource: ["comments"] } },
          },
          {
            name: "Reply to Comment",
            value: "reply_comment",
            displayOptions: { show: { resource: ["comments"] } },
          },
        ],
      },
      {
        name: "returnAll",
        displayName: "Return all",
        type: "boolean",
        default: false,
        description:
          "When off (default), returns only the Limit page. When on, pages through history up to the safety ceiling.",
        displayOptions: {
          show: {
            resource: ["media", "comments"],
            operation: ["list_media", "list_comments", "list_replies"],
          },
        },
      },
      {
        name: "limit",
        displayName: "Limit",
        type: "number",
        default: 25,
        min: 1,
        max: 100,
        description: "Max media/comments to return in this run (default 25).",
        displayOptions: {
          show: {
            resource: ["media", "comments"],
            operation: ["list_media", "list_comments", "list_replies"],
          },
          hide: { returnAll: [true] },
        },
      },
      {
        name: "after",
        displayName: "After cursor",
        type: "string",
        expression: true,
        default: "",
        placeholder: "From previous run output.paging.cursors.after",
        description:
          "Continue Media → List from a previous page cursor (output.paging.cursors.after / afterCursor). Leave empty for the latest page. Default list returns 25 items; Return all must be on to fetch full history.",
        displayOptions: {
          show: {
            resource: ["media"],
            operation: ["list_media"],
            returnAll: [false],
          },
        },
      },
      {
        name: "insightsPermissionNotice",
        displayName: "Insights permission",
        type: "notice",
        customRenderer: "instagramInsightsNotice",
        displayOptions: {
          show: { resource: ["insights"] },
        },
      },
      {
        name: "mediaId",
        displayName: "Media / Post",
        type: "string",
        required: true,
        expression: true,
        customRenderer: "instagramMediaLocator",
        locatorModeField: "mediaIdMode",
        placeholder: "17895695668004550",
        displayOptions: {
          show: {
            resource: ["media", "insights", "comments"],
            operation: [
              "get_media",
              "media_insights",
              "list_comments",
              "list_replies",
              "reply_comment",
            ],
          },
        },
      },
      {
        name: "commentId",
        displayName: "Comment",
        type: "string",
        required: true,
        expression: true,
        customRenderer: "instagramCommentLocator",
        locatorModeField: "commentIdMode",
        placeholder: "17850000000000000",
        displayOptions: {
          show: {
            resource: ["comments"],
            operation: ["list_replies", "reply_comment"],
          },
        },
      },
      {
        name: "message",
        displayName: "Message",
        type: "string",
        required: true,
        expression: true,
        multiline: true,
        placeholder: "{{item.reply}}",
        displayOptions: {
          show: { resource: ["comments"], operation: ["reply_comment"] },
        },
      },
      {
        name: "mediaType",
        displayName: "Media type",
        type: "options",
        default: "",
        description: "Optional. Fetched automatically when blank.",
        options: [
          { name: "Auto-detect", value: "" },
          { name: "Image", value: "IMAGE" },
          { name: "Video", value: "VIDEO" },
          { name: "Carousel", value: "CAROUSEL_ALBUM" },
          { name: "Reels", value: "REELS" },
          { name: "Story", value: "STORY" },
        ],
        displayOptions: {
          show: { resource: ["insights"], operation: ["media_insights"] },
        },
      },
      {
        name: "insightsPreset",
        displayName: "Insights mode",
        type: "options",
        default: "overview",
        description:
          "Performance metrics never use age/gender/city/country breakdowns. Demographics is a separate mode.",
        options: [
          { name: "Performance · Overview", value: "overview" },
          { name: "Performance · Engagement", value: "engagement" },
          { name: "Performance · Audience", value: "audience" },
          { name: "Audience · Demographics", value: "demographics" },
          { name: "Performance · Custom", value: "custom" },
        ],
        displayOptions: {
          show: { resource: ["insights"], operation: ["account_insights"] },
        },
      },
      {
        name: "mediaInsightsPreset",
        displayName: "Metric preset",
        type: "options",
        default: "overview",
        options: [
          { name: "Overview", value: "overview" },
          { name: "Engagement", value: "engagement" },
          { name: "Reels", value: "reels" },
          { name: "Stories", value: "stories" },
          { name: "Custom", value: "custom" },
        ],
        displayOptions: {
          show: { resource: ["insights"], operation: ["media_insights"] },
        },
      },
      {
        name: "metrics",
        displayName: "Metrics",
        type: "multiOptions",
        default: [],
        options: [
          {
            name: "Views",
            value: "views",
            displayOptions: {
              showAny: [
                { operation: ["media_insights"], mediaInsightsPreset: ["custom"] },
                { operation: ["account_insights"], insightsPreset: ["custom"] },
              ],
            },
          },
          {
            name: "Reach",
            value: "reach",
            displayOptions: {
              showAny: [
                { operation: ["media_insights"], mediaInsightsPreset: ["custom"] },
                { operation: ["account_insights"], insightsPreset: ["custom"] },
              ],
            },
          },
          {
            name: "Follower count",
            value: "follower_count",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Profile views",
            value: "profile_views",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Accounts engaged",
            value: "accounts_engaged",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Total interactions",
            value: "total_interactions",
            displayOptions: {
              showAny: [
                { operation: ["media_insights"], mediaInsightsPreset: ["custom"] },
                { operation: ["account_insights"], insightsPreset: ["custom"] },
              ],
            },
          },
          {
            name: "Likes",
            value: "likes",
            displayOptions: {
              showAny: [
                { operation: ["media_insights"], mediaInsightsPreset: ["custom"] },
                { operation: ["account_insights"], insightsPreset: ["custom"] },
              ],
            },
          },
          {
            name: "Comments",
            value: "comments",
            displayOptions: {
              showAny: [
                { operation: ["media_insights"], mediaInsightsPreset: ["custom"] },
                { operation: ["account_insights"], insightsPreset: ["custom"] },
              ],
            },
          },
          {
            name: "Shares",
            value: "shares",
            displayOptions: {
              showAny: [
                { operation: ["media_insights"], mediaInsightsPreset: ["custom"] },
                { operation: ["account_insights"], insightsPreset: ["custom"] },
              ],
            },
          },
          {
            name: "Saves",
            value: "saves",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Saved (media)",
            value: "saved",
            displayOptions: {
              show: {
                operation: ["media_insights"],
                mediaInsightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Replies",
            value: "replies",
            displayOptions: {
              showAny: [
                { operation: ["media_insights"], mediaInsightsPreset: ["custom"] },
                { operation: ["account_insights"], insightsPreset: ["custom"] },
              ],
            },
          },
          {
            name: "Follows and unfollows",
            value: "follows_and_unfollows",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Profile links taps",
            value: "profile_links_taps",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Online followers",
            value: "online_followers",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Follower demographics",
            value: "follower_demographics",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["demographics"],
              },
            },
          },
          {
            name: "Engaged audience demographics",
            value: "engaged_audience_demographics",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["demographics"],
              },
            },
          },
          {
            name: "Reached audience demographics",
            value: "reached_audience_demographics",
            displayOptions: {
              show: {
                operation: ["account_insights"],
                insightsPreset: ["demographics"],
              },
            },
          },
          {
            name: "Reels avg watch time",
            value: "ig_reels_avg_watch_time",
            displayOptions: {
              show: {
                operation: ["media_insights"],
                mediaInsightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Reels total watch time",
            value: "ig_reels_video_view_total_time",
            displayOptions: {
              show: {
                operation: ["media_insights"],
                mediaInsightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Navigation (story)",
            value: "navigation",
            displayOptions: {
              show: {
                operation: ["media_insights"],
                mediaInsightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Exits (story)",
            value: "exits",
            displayOptions: {
              show: {
                operation: ["media_insights"],
                mediaInsightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Taps forward (story)",
            value: "taps_forward",
            displayOptions: {
              show: {
                operation: ["media_insights"],
                mediaInsightsPreset: ["custom"],
              },
            },
          },
          {
            name: "Taps back (story)",
            value: "taps_back",
            displayOptions: {
              show: {
                operation: ["media_insights"],
                mediaInsightsPreset: ["custom"],
              },
            },
          },
        ],
        displayOptions: {
          show: { resource: ["insights"] },
          showAny: [
            {
              operation: ["account_insights"],
              insightsPreset: ["custom", "demographics"],
            },
            {
              operation: ["media_insights"],
              mediaInsightsPreset: ["custom"],
            },
          ],
        },
      },
      {
        name: "period",
        displayName: "Period",
        type: "options",
        default: "day",
        options: [
          { name: "Day", value: "day" },
          { name: "Week", value: "week" },
          { name: "28 days", value: "days_28" },
          { name: "Lifetime", value: "lifetime" },
          { name: "Total over range", value: "total_over_range" },
        ],
        displayOptions: {
          show: {
            resource: ["insights"],
            operation: ["account_insights"],
            insightsPreset: ["overview", "engagement", "audience", "custom"],
          },
        },
      },
      {
        name: "breakdown",
        displayName: "Breakdown",
        type: "options",
        default: "age",
        description: "Only for audience demographic insights.",
        options: [
          { name: "Age", value: "age" },
          { name: "City", value: "city" },
          { name: "Country", value: "country" },
          { name: "Gender", value: "gender" },
          { name: "Follow type", value: "follow_type" },
        ],
        displayOptions: {
          show: {
            resource: ["insights"],
            operation: ["account_insights"],
            insightsPreset: ["demographics"],
          },
        },
      },
      {
        name: "timeframe",
        displayName: "Timeframe",
        type: "options",
        default: "this_month",
        description:
          "Required for engaged and reached audience demographics. Applied to the demographic request.",
        options: [
          { name: "This week", value: "this_week" },
          { name: "This month", value: "this_month" },
        ],
        displayOptions: {
          show: {
            resource: ["insights"],
            operation: ["account_insights"],
            insightsPreset: ["demographics"],
          },
        },
      },
      {
        name: "dateRange",
        displayName: "Date range",
        type: "options",
        default: "last7days",
        options: [
          { name: "Last 7 days", value: "last7days" },
          { name: "Last 14 days", value: "last14days" },
          { name: "Last 28 days", value: "last28days" },
          { name: "Last 30 days", value: "last30days" },
          { name: "This month", value: "thisMonth" },
          { name: "Last month", value: "lastMonth" },
          { name: "Custom", value: "custom" },
        ],
        displayOptions: {
          show: {
            resource: ["insights"],
            operation: ["account_insights"],
            insightsPreset: ["overview", "engagement", "audience", "custom"],
            period: ["day", "week", "days_28", "total_over_range"],
          },
        },
      },
      {
        name: "since",
        displayName: "Since",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: {
          show: {
            resource: ["insights"],
            operation: ["account_insights"],
            insightsPreset: ["overview", "engagement", "audience", "custom"],
            dateRange: ["custom"],
          },
        },
      },
      {
        name: "until",
        displayName: "Until",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: {
          show: {
            resource: ["insights"],
            operation: ["account_insights"],
            insightsPreset: ["overview", "engagement", "audience", "custom"],
            dateRange: ["custom"],
          },
        },
      },
      {
        name: "imageUrl",
        displayName: "Image",
        type: "string",
        required: true,
        expression: true,
        customRenderer: "instagramPublishMedia",
        locatorModeField: "imageUrlMode",
        locatorKind: "image",
        placeholder: "https://cdn.example.com/image.jpg",
        displayOptions: {
          show: { resource: ["publish"], operation: ["publish_image"] },
        },
      },
      {
        name: "videoUrl",
        displayName: "Video",
        type: "string",
        required: true,
        expression: true,
        customRenderer: "instagramPublishMedia",
        locatorModeField: "videoUrlMode",
        locatorKind: "video",
        placeholder: "https://cdn.example.com/video.mp4",
        displayOptions: {
          show: {
            resource: ["publish"],
            operation: ["publish_reel"],
          },
        },
      },
      {
        name: "storyMediaType",
        displayName: "Story media type",
        type: "options",
        default: "IMAGE",
        options: [
          { name: "Image", value: "IMAGE" },
          { name: "Video", value: "VIDEO" },
        ],
        displayOptions: {
          show: { resource: ["publish"], operation: ["publish_story"] },
        },
      },
      {
        name: "mediaUrl",
        displayName: "Story media",
        type: "string",
        required: true,
        expression: true,
        customRenderer: "instagramPublishMedia",
        locatorModeField: "mediaUrlMode",
        locatorKind: "story",
        placeholder: "https://cdn.example.com/story.jpg",
        displayOptions: {
          show: { resource: ["publish"], operation: ["publish_story"] },
        },
      },
      {
        name: "coverUrl",
        displayName: "Cover image",
        type: "string",
        expression: true,
        customRenderer: "instagramPublishMedia",
        locatorModeField: "coverUrlMode",
        locatorKind: "image",
        placeholder: "https://cdn.example.com/cover.jpg",
        displayOptions: {
          show: { resource: ["publish"], operation: ["publish_reel"] },
        },
      },
      {
        name: "shareToFeed",
        displayName: "Share to feed",
        type: "boolean",
        default: true,
        displayOptions: {
          show: { resource: ["publish"], operation: ["publish_reel"] },
        },
      },
      {
        name: "carouselItems",
        displayName: "Carousel items",
        type: "json",
        required: true,
        multiline: true,
        default:
          '[{"type":"IMAGE","mediaUrl":"https://cdn.example.com/1.jpg"},{"type":"IMAGE","mediaUrl":"https://cdn.example.com/2.jpg"}]',
        description:
          "Array of 2–10 items: { type: IMAGE|VIDEO, mediaUrl: https://... }",
        displayOptions: {
          show: { resource: ["publish"], operation: ["publish_carousel"] },
        },
      },
      {
        name: "caption",
        displayName: "Caption",
        type: "string",
        expression: true,
        multiline: true,
        displayOptions: {
          show: {
            resource: ["publish"],
            operation: ["publish_image", "publish_carousel", "publish_reel"],
          },
        },
      },
      {
        name: "altText",
        displayName: "Alt text",
        type: "string",
        expression: true,
        displayOptions: {
          show: { resource: ["publish"], operation: ["publish_image"] },
        },
      },
      {
        name: "publishKey",
        displayName: "Publish key",
        type: "string",
        expression: true,
        description:
          "Optional idempotency key. Retries with the same key will not create a duplicate post.",
        displayOptions: {
          show: {
            resource: ["publish"],
            operation: [
              "publish_image",
              "publish_carousel",
              "publish_reel",
              "publish_story",
            ],
          },
        },
      },
    ],

    metaAds: [
      {
        name: "credentialId",
        displayName: "Meta Ads Account",
        type: "credential",
        customRenderer: "credential",
        required: true,
        credentialTypes: ["meta_ads"],
      },
      {
        name: "platformScope",
        displayName: "Platform",
        type: "options",
        default: "all",
        description:
          "Paid media reporting scope across Meta. Not an organic account selector.",
        options: [
          { name: "All Meta", value: "all" },
          { name: "Facebook", value: "facebook" },
          { name: "Instagram", value: "instagram" },
        ],
      },
      {
        name: "adAccountId",
        displayName: "Ad Account",
        type: "string",
        required: true,
        customRenderer: "metaAdAccount",
        description: "Accessible ad accounts for the selected Meta login.",
        displayOptions: {
          showAny: [
            {
              resource: [
                "campaign",
                "adSet",
                "ad",
                "insights",
                "report",
                "delivery",
              ],
            },
            { resource: ["adAccount"], operation: ["get"] },
          ],
        },
      },
      {
        name: "resource",
        displayName: "Resource",
        type: "options",
        default: "insights",
        options: [
          { name: "Ad Account", value: "adAccount" },
          { name: "Campaign", value: "campaign" },
          { name: "Ad Set", value: "adSet" },
          { name: "Ad", value: "ad" },
          { name: "Insights", value: "insights" },
          { name: "Delivery", value: "delivery" },
          { name: "Report (legacy)", value: "report" },
        ],
      },
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "runReport",
        options: [
          {
            name: "Get Account",
            value: "get",
            displayOptions: { show: { resource: ["adAccount"] } },
          },
          {
            name: "List Accessible Accounts",
            value: "listAccessible",
            displayOptions: { show: { resource: ["adAccount"] } },
          },
          {
            name: "List Campaigns",
            value: "list",
            displayOptions: { show: { resource: ["campaign"] } },
          },
          {
            name: "Get Campaign",
            value: "get",
            displayOptions: { show: { resource: ["campaign"] } },
          },
          {
            name: "List Ad Sets",
            value: "list",
            displayOptions: { show: { resource: ["adSet"] } },
          },
          {
            name: "Get Ad Set",
            value: "get",
            displayOptions: { show: { resource: ["adSet"] } },
          },
          {
            name: "List Ads",
            value: "list",
            displayOptions: { show: { resource: ["ad"] } },
          },
          {
            name: "Get Ad",
            value: "get",
            displayOptions: { show: { resource: ["ad"] } },
          },
          {
            name: "Run Report",
            value: "runReport",
            displayOptions: { show: { resource: ["insights", "report"] } },
          },
          {
            name: "List Statuses",
            value: "listStatuses",
            displayOptions: { show: { resource: ["delivery"] } },
          },
        ],
      },
      {
        name: "deliveryLevel",
        displayName: "Level",
        type: "options",
        default: "campaign",
        options: [
          { name: "Campaign", value: "campaign" },
          { name: "Ad Set", value: "adset" },
          { name: "Ad", value: "ad" },
        ],
        displayOptions: { show: { resource: ["delivery"] } },
      },
      {
        name: "reportType",
        displayName: "Report / Level",
        type: "options",
        default: "campaign_performance",
        options: [
          { name: "Account Performance", value: "account_performance" },
          { name: "Campaign Performance", value: "campaign_performance" },
          { name: "Ad Set Performance", value: "ad_set_performance" },
          { name: "Ad Performance", value: "ad_performance" },
        ],
        displayOptions: { show: { resource: ["insights", "report"] } },
      },
      {
        name: "campaignId",
        displayName: "Campaign ID",
        type: "string",
        expression: true,
        placeholder: "Numeric campaign id",
        displayOptions: {
          show: {
            resource: ["campaign", "adSet", "ad", "delivery"],
            operation: ["get", "list", "listStatuses"],
          },
        },
      },
      {
        name: "adSetId",
        displayName: "Ad Set ID",
        type: "string",
        expression: true,
        placeholder: "Numeric ad set id",
        displayOptions: {
          show: {
            resource: ["adSet", "ad"],
            operation: ["get", "list"],
          },
        },
      },
      {
        name: "adId",
        displayName: "Ad ID",
        type: "string",
        expression: true,
        placeholder: "Numeric ad id",
        displayOptions: {
          show: {
            resource: ["ad"],
            operation: ["get"],
          },
        },
      },
      {
        name: "objective",
        displayName: "Objective",
        type: "string",
        expression: true,
        placeholder: "e.g. OUTCOME_LEADS",
        description: "Optional Meta objective filter (list operations).",
        displayOptions: {
          show: {
            resource: ["campaign", "delivery"],
            operation: ["list", "listStatuses"],
          },
        },
      },
      {
        name: "effectiveStatus",
        displayName: "Status",
        type: "string",
        expression: true,
        placeholder: "ACTIVE,PAUSED",
        description: "Optional effective_status filter (comma-separated).",
        displayOptions: {
          show: {
            resource: ["campaign", "adSet", "ad", "delivery"],
            operation: ["list", "listStatuses"],
          },
        },
      },
      {
        name: "dateRange",
        displayName: "Date range",
        type: "options",
        default: "last7days",
        options: [
          { name: "Today", value: "today" },
          { name: "Yesterday", value: "yesterday" },
          { name: "Last 7 days", value: "last7days" },
          { name: "Last 14 days", value: "last14days" },
          { name: "Last 30 days", value: "last30days" },
          { name: "This month", value: "thisMonth" },
          { name: "Last month", value: "lastMonth" },
          { name: "Custom", value: "custom" },
        ],
        displayOptions: { show: { resource: ["insights", "report"] } },
      },
      {
        name: "customStartDate",
        displayName: "Start date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: {
          show: { resource: ["insights", "report"], dateRange: ["custom"] },
        },
      },
      {
        name: "customEndDate",
        displayName: "End date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: {
          show: { resource: ["insights", "report"], dateRange: ["custom"] },
        },
      },
      {
        name: "platformBreakdown",
        displayName: "Platform breakdown",
        type: "boolean",
        default: false,
        description:
          "When Platform is All Meta, break insights down by Facebook / Instagram publisher platform.",
        displayOptions: {
          show: {
            resource: ["insights", "report"],
            platformScope: ["all"],
          },
        },
      },
      {
        name: "filters",
        displayName: "Filters",
        type: "json",
        customRenderer: "metaAdsFilters",
        displayOptions: { show: { resource: ["insights", "report"] } },
      },
      {
        name: "returnAll",
        displayName: "Return all",
        type: "boolean",
        default: false,
        description:
          "When off (default), returns only the Limit page. When on, pages up to the safety ceiling.",
        displayOptions: {
          showAny: [
            { resource: ["insights", "report"] },
            {
              resource: ["adAccount"],
              operation: ["listAccessible", "list"],
            },
            {
              resource: ["campaign", "adSet", "ad", "delivery"],
              operation: ["list", "listStatuses"],
            },
          ],
        },
      },
      {
        name: "limit",
        displayName: "Limit",
        type: "number",
        default: 25,
        min: 1,
        max: 2000,
        description: "Max rows for this run (insights default 100 when legacy).",
        displayOptions: {
          showAny: [
            { resource: ["insights", "report"] },
            {
              resource: ["adAccount"],
              operation: ["listAccessible", "list"],
            },
            {
              resource: ["campaign", "adSet", "ad", "delivery"],
              operation: ["list", "listStatuses"],
            },
          ],
          hide: { returnAll: [true] },
        },
      },
      {
        name: "after",
        displayName: "After cursor",
        type: "string",
        expression: true,
        placeholder: "Paging cursor from prior run",
        displayOptions: {
          showAny: [
            {
              resource: ["adAccount"],
              operation: ["listAccessible", "list"],
            },
            {
              resource: ["campaign", "adSet", "ad", "delivery"],
              operation: ["list", "listStatuses"],
            },
          ],
          hide: { returnAll: [true] },
        },
      },
    ],

    metaLeadDiscovery: [
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "discover_by_category",
        required: true,
        options: [
          { name: "Discover Leads by Service Category", value: "discover_by_category" },
          { name: "Discover Leads by Custom Keywords", value: "discover_by_custom_keywords" },
          { name: "Search Posts", value: "search_posts" },
          { name: "Get Post Details", value: "get_post_details" },
        ],
      },
      {
        name: "metaPlatform",
        displayName: "Platform",
        type: "options",
        default: "facebook",
        options: [
          { name: "Facebook", value: "facebook" },
          { name: "Instagram", value: "instagram" },
          { name: "Both", value: "both" },
        ],
      },
      {
        name: "dataProvider",
        displayName: "Data Provider",
        type: "options",
        default: "apify",
        options: [
          { name: "Apify (public-content actors)", value: "apify" },
          { name: "Official Meta Graph (not available for public search)", value: "official_graph" },
        ],
      },
      {
        name: "metaLeadConfig",
        displayName: "Lead Discovery",
        type: "json",
        customRenderer: "metaLeadDiscoveryFields",
      },
    ],

    xLeadDiscovery: [
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "discover_by_category",
        required: true,
        options: [
          { name: "Discover Leads by Service Category", value: "discover_by_category" },
          { name: "Discover Leads by Custom Keywords", value: "discover_by_custom_keywords" },
          { name: "Search Posts", value: "search_posts" },
          { name: "Get Post Details", value: "get_post_details" },
        ],
      },
      {
        name: "dataProvider",
        displayName: "Data Provider",
        type: "options",
        default: "apify",
        options: [
          { name: "Apify tweet scraper", value: "apify" },
          { name: "Official X API (not configured)", value: "official_x" },
        ],
      },
      {
        name: "xLeadConfig",
        displayName: "Lead Discovery",
        type: "json",
        customRenderer: "xLeadDiscoveryFields",
      },
    ],

    dataEnrichment: [
      {
        name: "dataEnrichmentConfig",
        displayName: "Data Enrichment",
        type: "json",
        customRenderer: "dataEnrichmentFields",
      },
    ],

    linkedinLeadDiscovery: [
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "discover_by_category",
        required: true,
        options: [
          {
            name: "Discover Leads by Service Category",
            value: "discover_by_category",
          },
          {
            name: "Discover Leads by Custom Keywords",
            value: "discover_by_custom_keywords",
          },
          {
            name: "Search LinkedIn Posts",
            value: "search_posts",
          },
          {
            name: "Get Post Details",
            value: "get_post_details",
          },
        ],
      },
      {
        name: "dataProvider",
        displayName: "Data Provider",
        type: "options",
        default: "opsai_native",
        options: [
          { name: "OpsAi Native (primary)", value: "opsai_native" },
          { name: "Apify (optional)", value: "apify" },
        ],
      },
      {
        name: "linkedinLeadConfig",
        displayName: "Lead Discovery",
        type: "json",
        customRenderer: "linkedinLeadDiscoveryFields",
      },
    ],

    facebookPage: [
      {
        name: "credentialId",
        displayName: "Facebook Page Account",
        type: "credential",
        customRenderer: "credential",
        required: true,
        credentialTypes: ["facebook_page"],
      },
      {
        name: "resource",
        displayName: "Resource",
        type: "options",
        default: "page",
        options: [
          { name: "Page", value: "page" },
          { name: "Post", value: "post" },
          { name: "Insights", value: "insights" },
          { name: "Comments", value: "comments" },
          { name: "Publish", value: "publish" },
        ],
      },
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "get",
        options: [
          {
            name: "Get Page",
            value: "get",
            displayOptions: { show: { resource: ["page"] } },
          },
          {
            name: "List Posts",
            value: "list",
            displayOptions: { show: { resource: ["post"] } },
          },
          {
            name: "Get Post",
            value: "get",
            displayOptions: { show: { resource: ["post"] } },
          },
          {
            name: "Page Insights",
            value: "page",
            displayOptions: { show: { resource: ["insights"] } },
          },
          {
            name: "Post Insights",
            value: "post",
            displayOptions: { show: { resource: ["insights"] } },
          },
          {
            name: "List Comments",
            value: "list",
            displayOptions: { show: { resource: ["comments"] } },
          },
          {
            name: "Create Text Post",
            value: "create_text_post",
            displayOptions: { show: { resource: ["publish"] } },
          },
          {
            name: "Create Link Post",
            value: "create_link_post",
            displayOptions: { show: { resource: ["publish"] } },
          },
        ],
      },
      {
        name: "pageId",
        displayName: "Page",
        type: "string",
        required: true,
        customRenderer: "facebookPagePicker",
        description: "Connected Facebook Pages for this login.",
      },
      {
        name: "postId",
        displayName: "Post",
        type: "string",
        required: true,
        expression: true,
        customRenderer: "facebookPagePostPicker",
        displayOptions: {
          showAny: [
            { resource: ["post"], operation: ["get"] },
            { resource: ["comments"], operation: ["list"] },
            { resource: ["insights"], operation: ["post"] },
          ],
        },
      },
      {
        name: "reportType",
        displayName: "Report",
        type: "options",
        default: "page_overview",
        options: [
          {
            name: "Page overview",
            value: "page_overview",
            displayOptions: { show: { resource: ["insights"], operation: ["page"] } },
          },
          {
            name: "Page audience",
            value: "page_audience",
            displayOptions: { show: { resource: ["insights"], operation: ["page"] } },
          },
          {
            name: "Page engagement",
            value: "page_engagement",
            displayOptions: { show: { resource: ["insights"], operation: ["page"] } },
          },
          {
            name: "Post overview",
            value: "post_overview",
            displayOptions: { show: { resource: ["insights"], operation: ["post"] } },
          },
          {
            name: "Post reactions",
            value: "post_reactions",
            displayOptions: { show: { resource: ["insights"], operation: ["post"] } },
          },
        ],
        displayOptions: { show: { resource: ["insights"] } },
      },
      {
        name: "period",
        displayName: "Period",
        type: "options",
        default: "day",
        options: [
          { name: "Day", value: "day" },
          { name: "Week", value: "week" },
          { name: "28 days", value: "days_28" },
        ],
        displayOptions: {
          show: { resource: ["insights"], operation: ["page"] },
        },
      },
      {
        name: "message",
        displayName: "Message",
        type: "string",
        required: true,
        expression: true,
        multiline: true,
        placeholder: "Post text",
        displayOptions: {
          show: {
            resource: ["publish"],
            operation: ["create_text_post", "create_link_post"],
          },
        },
      },
      {
        name: "link",
        displayName: "Link URL",
        type: "string",
        required: true,
        expression: true,
        placeholder: "https://example.com",
        displayOptions: {
          show: { resource: ["publish"], operation: ["create_link_post"] },
        },
      },
      {
        name: "returnAll",
        displayName: "Return all",
        type: "boolean",
        default: false,
        description:
          "When off (default), returns only the Limit page. When on, pages up to the safety ceiling.",
        displayOptions: {
          show: {
            resource: ["post", "comments"],
            operation: ["list"],
          },
        },
      },
      {
        name: "limit",
        displayName: "Limit",
        type: "number",
        default: 25,
        min: 1,
        max: 100,
        description: "Max posts/comments for this run (default 25).",
        displayOptions: {
          show: {
            resource: ["post", "comments"],
            operation: ["list"],
          },
          hide: { returnAll: [true] },
        },
      },
      {
        name: "after",
        displayName: "After cursor",
        type: "string",
        expression: true,
        default: "",
        placeholder: "From previous run output.paging.cursors.after",
        displayOptions: {
          show: {
            resource: ["post", "comments"],
            operation: ["list"],
            returnAll: [false],
          },
        },
      },
    ],

    googleAnalytics: [
      {
        name: "credentialId",
        displayName: "Google Analytics Account",
        type: "credential",
        customRenderer: "credential",
        required: true,
        credentialTypes: ["google_ga4"],
      },
      {
        name: "propertyId",
        displayName: "Property",
        type: "string",
        required: true,
        expression: true,
        customRenderer: "resourceLocator",
        locatorKind: "ga4Properties",
        locatorModes: ["account", "manual", "expression"],
        locatorModeField: "propertyIdMode",
        locatorLabelField: "propertyDisplayName",
        placeholder: "123456789",
      },
      {
        name: "dateRange",
        displayName: "Primary Date Range",
        type: "options",
        default: "last7days",
        options: [
          { name: "Today", value: "today" },
          { name: "Yesterday", value: "yesterday" },
          { name: "Last 7 days", value: "last7days" },
          { name: "Last 28 days", value: "last28days" },
          { name: "Last 30 days", value: "last30days" },
          { name: "Last calendar week", value: "lastCalendarWeek" },
          { name: "Last calendar month", value: "lastCalendarMonth" },
          { name: "Custom", value: "custom" },
        ],
      },
      {
        name: "startDate",
        displayName: "Primary Start Date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: {
          showAny: [
            { dateRange: ["custom"] },
            { comparisonEnabled: [true] },
          ],
        },
      },
      {
        name: "endDate",
        displayName: "Primary End Date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: {
          showAny: [
            { dateRange: ["custom"] },
            { comparisonEnabled: [true] },
          ],
        },
      },
      {
        name: "comparisonEnabled",
        displayName: "Compare Against",
        type: "boolean",
        default: false,
        description:
          "Fetch a second date range. Primary and comparison rows stay tagged separately (period=primary|comparison).",
      },
      {
        name: "comparisonStartDate",
        displayName: "Compare Against Start Date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: { show: { comparisonEnabled: [true] } },
      },
      {
        name: "comparisonEndDate",
        displayName: "Compare Against End Date",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: { show: { comparisonEnabled: [true] } },
      },
      {
        name: "metrics",
        displayName: "Metrics",
        type: "multiOptions",
        default: ["sessions", "totalUsers"],
        options: ga4MetricSchemaOptions,
      },
      {
        name: "dimensions",
        displayName: "Dimensions",
        type: "multiOptions",
        options: ga4DimensionSchemaOptions,
      },
      {
        name: "orderByField",
        displayName: "Order by",
        type: "options",
        customRenderer: "ga4OrderBy",
        description: "Choose from the metrics and dimensions selected above.",
      },
      {
        name: "orderDirection",
        displayName: "Order direction",
        type: "options",
        default: "descending",
        options: [
          { name: "Descending", value: "descending" },
          { name: "Ascending", value: "ascending" },
        ],
      },
      {
        name: "dimensionFilter",
        displayName: "Dimension filter",
        type: "collection",
        customRenderer: "ga4Filter",
        description: "Optional — one dimension filter (equals, contains, begins with, or in list).",
      },
      {
        name: "metricFilter",
        displayName: "Metric filter",
        type: "collection",
        customRenderer: "ga4Filter",
        description: "Optional — one metric filter (equals, greater than, less than, or between).",
      },
      {
        name: "limit",
        displayName: "Limit",
        type: "number",
        default: 100,
        min: 1,
        max: 10000,
        description: "Maximum rows to return (up to 10,000).",
        displayOptions: { hide: { returnAll: [true] } },
      },
      {
        name: "returnAll",
        displayName: "Return all (max 10,000 rows)",
        type: "boolean",
        default: false,
        description:
          "Fetch up to 10,000 rows in a single request. Larger result sets are not paginated yet.",
      },
    ],

    gmail: [
      {
        name: "credentialId",
        displayName: "Gmail Account",
        type: "credential",
        customRenderer: "credential",
        required: true,
        credentialTypes: ["google_gmail"],
      },
      {
        name: "resource",
        displayName: "Resource",
        type: "options",
        default: "message",
        options: [
          { name: "Message", value: "message" },
          { name: "Label", value: "label" },
        ],
      },
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "send",
        options: [
          { name: "Send", value: "send", displayOptions: { show: { resource: ["message"] } } },
          { name: "Get", value: "get", displayOptions: { show: { resource: ["message"] } } },
          { name: "Get Many", value: "getAll", displayOptions: { show: { resource: ["message", "label"] } } },
          { name: "Reply", value: "reply", displayOptions: { show: { resource: ["message"] } } },
          { name: "Add Label", value: "addLabels", displayOptions: { show: { resource: ["message"] } } },
          { name: "Remove Label", value: "removeLabels", displayOptions: { show: { resource: ["message"] } } },
          { name: "Mark Read", value: "markRead", displayOptions: { show: { resource: ["message"] } } },
          { name: "Mark Unread", value: "markUnread", displayOptions: { show: { resource: ["message"] } } },
          { name: "Delete", value: "delete", displayOptions: { show: { resource: ["message"] } } },
          { name: "Create", value: "create", displayOptions: { show: { resource: ["label"] } } },
        ],
      },
      {
        name: "to",
        displayName: "To",
        type: "string",
        required: true,
        expression: true,
        displayOptions: { show: { resource: ["message"], operation: ["send"] } },
      },
      {
        name: "subject",
        displayName: "Subject",
        type: "string",
        required: true,
        expression: true,
        displayOptions: { show: { resource: ["message"], operation: ["send"] } },
      },
      {
        name: "emailType",
        displayName: "Email Type",
        type: "options",
        default: "text",
        options: [
          { name: "Text", value: "text" },
          { name: "HTML", value: "html" },
        ],
        displayOptions: { show: { resource: ["message"], operation: ["send", "reply"] } },
      },
      {
        name: "message",
        displayName: "Message",
        type: "string",
        multiline: true,
        required: true,
        expression: true,
        displayOptions: { show: { resource: ["message"], operation: ["send", "reply"] } },
      },
      {
        name: "cc",
        displayName: "CC",
        type: "string",
        expression: true,
        displayOptions: { show: { resource: ["message"], operation: ["send", "reply"] } },
      },
      {
        name: "bcc",
        displayName: "BCC",
        type: "string",
        expression: true,
        displayOptions: { show: { resource: ["message"], operation: ["send", "reply"] } },
      },
      {
        name: "senderName",
        displayName: "Sender Name",
        type: "string",
        expression: true,
        displayOptions: { show: { resource: ["message"], operation: ["send", "reply"] } },
      },
      {
        name: "replyTo",
        displayName: "Reply To",
        type: "string",
        expression: true,
        displayOptions: { show: { resource: ["message"], operation: ["send", "reply"] } },
      },
      {
        name: "replyToSenderOnly",
        displayName: "Reply to sender only",
        type: "boolean",
        default: false,
        displayOptions: { show: { resource: ["message"], operation: ["reply"] } },
      },
      {
        name: "binaryProperty",
        displayName: "Attachment binary",
        type: "string",
        default: "data",
        description: "WorkflowItem binary property to attach. Filesystem paths are not accepted.",
        displayOptions: { show: { resource: ["message"], operation: ["send", "reply"] } },
      },
      {
        name: "messageId",
        displayName: "Message ID",
        type: "string",
        required: true,
        expression: true,
        displayOptions: {
          show: {
            resource: ["message"],
            operation: ["reply", "get", "delete", "markRead", "markUnread", "addLabels", "removeLabels"],
          },
        },
      },
      {
        name: "simple",
        displayName: "Simple",
        type: "boolean",
        default: true,
        description: "Return message id, thread, and headers. Turn off to include the message body.",
        displayOptions: { show: { resource: ["message"], operation: ["get", "getAll"] } },
      },
      {
        name: "returnAll",
        displayName: "Return All",
        type: "boolean",
        default: false,
        description: "Page through Gmail results, up to the workflow safety cap.",
        displayOptions: { show: { operation: ["getAll"] } },
      },
      {
        name: "limit",
        displayName: "Limit",
        type: "number",
        default: 10,
        min: 1,
        max: 100,
        displayOptions: { show: { operation: ["getAll"] }, hide: { returnAll: [true] } },
      },
      {
        name: "query",
        displayName: "Search Query",
        type: "string",
        expression: true,
        description: "Gmail search syntax, for example from:alice subject:invoice is:unread.",
        displayOptions: { show: { resource: ["message"], operation: ["getAll"] } },
      },
      {
        name: "labelIds",
        displayName: "Labels",
        type: "string",
        expression: true,
        customRenderer: "resourceLocator",
        locatorKind: "gmailLabels",
        locatorModes: ["account", "manual", "expression"],
        locatorModeField: "labelIdsMode",
        locatorMulti: true,
        displayOptions: {
          showAny: [
            { resource: ["message"], operation: ["addLabels", "removeLabels"] },
            { resource: ["message"], operation: ["getAll"] },
          ],
        },
      },
      {
        name: "sender",
        displayName: "Sender",
        type: "string",
        expression: true,
        displayOptions: { show: { resource: ["message"], operation: ["getAll"] } },
      },
      {
        name: "readStatus",
        displayName: "Read Status",
        type: "options",
        default: "any",
        options: [
          { name: "Any", value: "any" },
          { name: "Unread", value: "unread" },
          { name: "Read", value: "read" },
        ],
        displayOptions: { show: { resource: ["message"], operation: ["getAll"] } },
      },
      {
        name: "receivedAfter",
        displayName: "Received After",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: { show: { resource: ["message"], operation: ["getAll"] } },
      },
      {
        name: "receivedBefore",
        displayName: "Received Before",
        type: "string",
        expression: true,
        placeholder: "YYYY-MM-DD",
        displayOptions: { show: { resource: ["message"], operation: ["getAll"] } },
      },
      {
        name: "includeSpamTrash",
        displayName: "Include Spam/Trash",
        type: "boolean",
        default: false,
        displayOptions: { show: { resource: ["message"], operation: ["getAll"] } },
      },
      {
        name: "labelName",
        displayName: "Name",
        type: "string",
        required: true,
        expression: true,
        displayOptions: { show: { resource: ["label"], operation: ["create"] } },
      },
      {
        name: "labelListVisibility",
        displayName: "Label list visibility",
        type: "options",
        default: "labelShow",
        options: [
          { name: "Show", value: "labelShow" },
          { name: "Show if unread", value: "labelShowIfUnread" },
          { name: "Hide", value: "labelHide" },
        ],
        displayOptions: { show: { resource: ["label"], operation: ["create"] } },
      },
      {
        name: "messageListVisibility",
        displayName: "Message list visibility",
        type: "options",
        default: "show",
        options: [
          { name: "Show", value: "show" },
          { name: "Hide", value: "hide" },
        ],
        displayOptions: { show: { resource: ["label"], operation: ["create"] } },
      },
    ],

    gmailTrigger: [
      {
        name: "credentialId",
        displayName: "Gmail Account",
        type: "credential",
        customRenderer: "credential",
        required: true,
        credentialTypes: ["google_gmail"],
      },
      {
        name: "pollIntervalMs",
        displayName: "Poll interval (ms)",
        type: "number",
        default: 300000,
        min: 60000,
      },
      {
        name: "unreadOnly",
        displayName: "Unread only",
        type: "boolean",
        default: true,
      },
      { name: "gmailLabel", displayName: "Gmail label", type: "string", customRenderer: "resourceLocator", locatorKind: "gmailLabels", locatorModes: ["account", "manual", "expression"], locatorModeField: "gmailLabelMode" },
      { name: "from", displayName: "From", type: "string", expression: true },
      { name: "to", displayName: "To", type: "string", expression: true },
      { name: "subject", displayName: "Subject", type: "string", expression: true },
      { name: "query", displayName: "Gmail query", type: "string", expression: true },
    ],

    googleSheets: [
      {
        name: "credentialId",
        displayName: "Google Sheets Account",
        type: "credential",
        customRenderer: "credential",
        required: true,
        credentialTypes: ["google_sheets"],
      },
      {
        name: "operation",
        displayName: "Operation",
        type: "options",
        default: "readRows",
        options: [
          { name: "Get spreadsheet", value: "getSpreadsheet" },
          { name: "Read rows", value: "readRows" },
          { name: "Append rows", value: "appendRows" },
          { name: "Append or update rows", value: "appendOrUpdateRows" },
          { name: "Update rows", value: "updateRows" },
          { name: "Clear range", value: "clearRange" },
          { name: "Create spreadsheet", value: "createSpreadsheet" },
          { name: "Add sheet", value: "addSheet" },
        ],
      },
      {
        name: "spreadsheetId",
        displayName: "Spreadsheet",
        type: "string",
        required: true,
        expression: true,
        customRenderer: "resourceLocator",
        locatorKind: "spreadsheetId",
        locatorModes: ["manual", "expression"],
        locatorModeField: "spreadsheetIdMode",
        placeholder: "Spreadsheet ID or https://docs.google.com/spreadsheets/d/…",
        displayOptions: { hide: { operation: ["createSpreadsheet"] } },
      },
      {
        name: "sheetName",
        displayName: "Sheet / Tab",
        type: "string",
        expression: true,
        customRenderer: "resourceLocator",
        locatorKind: "sheetTabs",
        locatorModes: ["account", "manual", "expression"],
        locatorModeField: "sheetNameMode",
      },
      {
        name: "range",
        displayName: "Range",
        type: "string",
        default: "A:Z",
        expression: true,
        displayOptions: {
          show: {
            operation: [
              "readRows",
              "appendRows",
              "appendOrUpdateRows",
              "updateRows",
              "clearRange",
            ],
          },
        },
      },
      {
        name: "hasHeaderRow",
        displayName: "Header row",
        type: "boolean",
        default: true,
      },
      {
        name: "matchColumn",
        displayName: "Matching column",
        type: "string",
        placeholder: "Column header name (e.g. LinkedIn Post URL)",
        expression: true,
        description:
          "Spreadsheet header (or mapped path) used to find existing rows. For lead workflows, prefer the header mapped from sourcePostUrl when available.",
        displayOptions: {
          show: { operation: ["appendOrUpdateRows", "updateRows"] },
        },
      },
      {
        name: "columnMappings",
        displayName: "Columns & mapping",
        type: "json",
        default: [],
        customRenderer: "googleSheetsColumnMapping",
        description:
          "Define spreadsheet columns and map each to an incoming field, expression, static value, or leave blank.",
        displayOptions: {
          show: {
            operation: [
              "appendRows",
              "appendOrUpdateRows",
              "updateRows",
              "createSpreadsheet",
              "addSheet",
            ],
          },
        },
      },
      {
        name: "valueInputMode",
        displayName: "Value input",
        type: "options",
        default: "USER_ENTERED",
        options: [
          { name: "USER_ENTERED", value: "USER_ENTERED" },
          { name: "RAW", value: "RAW" },
        ],
        displayOptions: {
          show: {
            operation: [
              "appendRows",
              "appendOrUpdateRows",
              "updateRows",
              "createSpreadsheet",
              "addSheet",
            ],
          },
        },
      },
    ],

    aiGenerate: [
      {
        name: "provider",
        displayName: "Provider",
        type: "options",
        default: "openai",
        options: [
          { name: "OpenAI", value: "openai" },
          { name: "DeepSeek", value: "deepseek" },
          { name: "Gemini", value: "gemini" },
        ],
      },
      {
        name: "model",
        displayName: "Model",
        type: "string",
        placeholder: "gpt-4o-mini",
        required: true,
        expression: true,
        customRenderer: "resourceLocator",
        locatorKind: "aiModels",
        locatorModes: ["account", "manual", "expression"],
        locatorModeField: "modelMode",
      },
      {
        name: "systemPrompt",
        displayName: "Instructions",
        type: "string",
        multiline: true,
        expression: true,
        description:
          "Your task instructions for the AI. When upstream is GSC MCP Tools, evidence rules are applied automatically — they do not replace these instructions.",
      },
      {
        name: "prompt",
        displayName: "Workflow input",
        type: "string",
        multiline: true,
        expression: true,
        required: true,
        default: "{{input}}",
        description:
          "Upstream workflow data sent with the request. {{input}} resolves to connected node output (for example GSC MCP opportunities), not a second system prompt.",
      },
      {
        name: "temperature",
        displayName: "Temperature",
        type: "number",
        default: 0.4,
      },
      {
        name: "maxTokens",
        displayName: "Max Output Tokens",
        type: "number",
        default: 1200,
        min: 1,
        description:
          "Maximum number of tokens the AI can generate in its response.",
      },
      {
        name: "outputFormat",
        displayName: "Response format",
        type: "options",
        default: "text",
        options: [
          { name: "Text", value: "text" },
          { name: "JSON", value: "json" },
        ],
      },
    ],

    xlsxBuilder: [
      {
        name: "fileName",
        displayName: "File name",
        type: "string",
        default: "report.xlsx",
        expression: true,
      },
      {
        name: "binaryProperty",
        displayName: "Binary property",
        type: "string",
        default: "data",
      },
      {
        name: "sheets",
        displayName: "Sheets",
        type: "json",
        multiline: true,
        default: '[{"name":"Sheet1","headerRow":true}]',
        description: "Each sheet: name, headerRow, field/rowsField (array on input), optional columnOrder.",
      },
    ],
  };

export const NODE_PARAMETERS_PANEL: Partial<
  Record<WorkflowNodeType, "standard" | "trigger" | "bot" | "placeholder">
> = {
  trigger: "trigger",
  schedule: "trigger",
  webhook: "trigger",
  workflowTrigger: "trigger",
  errorTrigger: "trigger",
  gmailTrigger: "trigger",
  integration: "placeholder",
  noop: "placeholder",
  migrationUnsupported: "placeholder",
  aiModelProviderTest: "placeholder",
  aiToolProviderTest: "placeholder",
  aiMemoryProviderTest: "placeholder",
  aiAgentTest: "placeholder",
};

/** Contract-driven placeholder copy (avoids node-type switches in NodeInspector). */
export const NODE_PLACEHOLDER_KIND: Partial<
  Record<WorkflowNodeType, "stub" | "passthrough">
> = {
  integration: "stub",
  noop: "passthrough",
  migrationUnsupported: "stub",
  aiModelProviderTest: "stub",
  aiToolProviderTest: "stub",
  aiMemoryProviderTest: "stub",
  aiAgentTest: "stub",
};
