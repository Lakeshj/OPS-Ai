const express = require("express");
const validate = require("../../middleware/validate");
const {
  list,
  listCallableTargets,
  listErrorTargets,
  setErrorWorkflow,
  getById,
  create,
  update,
  remove,
  startRun,
  webhookTrigger,
  webhookTestTrigger,
  listRuns,
  getRun,
  getRunLineage,
  getErrorRouting,
  getChildInvocation,
  cancelRun,
  resumeRun,
  executeNodeStep,
  runToNode,
  executePrevious,
  getNodeInput,
  getEditorSession,
  syncEditorSessionFromRun,
  previewExpression,
  previewScheduleOccurrences,
  invalidateEditorSession,
  listCredentials,
  createCredential,
  updateCredential,
  removeCredential,
  startGoogleOAuth,
  getGoogleOAuthStatus,
  startMetaOAuth,
  listMetaAdAccounts,
  selectMetaAdAccount,
  startFacebookPageOAuth,
  getFacebookPageOAuthStatus,
  listFacebookPages,
  selectFacebookPage,
  listFacebookPagePostOptions,
  getLinkedInLeadDiscoveryCatalog,
  getLinkedInLeadDiscoveryUsage,
  getMetaLeadDiscoveryCatalog,
  getXLeadDiscoveryCatalog,
  getDataEnrichmentCatalog,
  testDataEnrichmentApollo,
  testDataEnrichmentHunter,
  getLeadDiscoveryApifyUsage,
  testLinkedInNativeFeed,
  testLinkedInPerigon,
  startInstagramOAuth,
  getInstagramOAuthStatus,
  listInstagramAccounts,
  getCredentialUsage,
  listInstagramMediaOptions,
  listInstagramCommentOptions,
  stageInstagramPublishMedia,
  listConnectionTypes,
  getCredentialEditor,
  startOAuth2,
  testCredential,
  listGscSites,
  listGa4Properties,
  listGmailLabels,
  listSheetTabs,
  fetchSheetHeaders,
  listGscMcpTools,
  executeGscMcpTool,
  gscMcpIntentHints,
  listMcpProviders,
  listMcpTools,
  getMcpTool,
  executeMcpTool,
  copilotContext,
  copilotValidatePlan,
  copilotApplyPlan,
  copilotDiagnose,
  copilotPlan,
  previewN8nImport,
  importN8nDraft,
  previewWorkflowImport,
  commitWorkflowImport,
  exportWorkflowNative,
} = require("./workflows.controller");
const {
  validateCreate,
  validateUpdate,
  validateCredential,
} = require("./workflows.validation");

const router = express.Router();

// Credentials live under /workflows but are workspace-scoped, so they are
// declared before the /:id routes to avoid being captured by them.
router.get("/credentials", listCredentials);
router.post("/credentials", validate(validateCredential), createCredential);
router.put("/credentials/:credentialId", updateCredential);
router.delete("/credentials/:credentialId", removeCredential);
router.get("/credentials/:credentialId/usage", getCredentialUsage);
router.get("/credentials/:credentialId/editor", getCredentialEditor);
router.post("/credentials/:credentialId/test", testCredential);
router.get("/connection-types", listConnectionTypes);
router.post("/google-oauth/start", startGoogleOAuth);
router.get("/google-oauth/status", getGoogleOAuthStatus);
router.post("/meta-oauth/start", startMetaOAuth);
router.get("/meta-oauth/ad-accounts", listMetaAdAccounts);
router.post("/facebook-page-oauth/start", startFacebookPageOAuth);
router.get("/facebook-page-oauth/status", getFacebookPageOAuthStatus);
router.get("/facebook-page-oauth/pages", listFacebookPages);
router.get("/facebook-page/post-options", listFacebookPagePostOptions);
router.post(
  "/credentials/:credentialId/facebook-page",
  selectFacebookPage
);
router.get(
  "/linkedin-lead-discovery/catalog",
  getLinkedInLeadDiscoveryCatalog
);
router.get(
  "/linkedin-lead-discovery/usage",
  getLinkedInLeadDiscoveryUsage
);
router.post(
  "/linkedin-lead-discovery/test-feed",
  testLinkedInNativeFeed
);
router.post(
  "/linkedin-lead-discovery/test-perigon",
  testLinkedInPerigon
);
router.get("/meta-lead-discovery/catalog", getMetaLeadDiscoveryCatalog);
router.get("/x-lead-discovery/catalog", getXLeadDiscoveryCatalog);
router.get("/data-enrichment/catalog", getDataEnrichmentCatalog);
router.post("/data-enrichment/test-apollo", testDataEnrichmentApollo);
router.post("/data-enrichment/test-hunter", testDataEnrichmentHunter);
router.get("/lead-discovery/apify-usage", getLeadDiscoveryApifyUsage);
router.post("/instagram-oauth/start", startInstagramOAuth);
router.get("/instagram-oauth/status", getInstagramOAuthStatus);
router.get("/instagram-oauth/accounts", listInstagramAccounts);
router.get("/instagram/media-options", listInstagramMediaOptions);
router.get("/instagram/comment-options", listInstagramCommentOptions);
router.post(
  "/instagram/stage-media",
  require("../../services/workflowInstagramPicker.service").stageUpload.single(
    "file"
  ),
  stageInstagramPublishMedia
);
router.post("/credentials/:credentialId/meta-ad-account", selectMetaAdAccount);
router.post("/oauth2/start", startOAuth2);
router.get("/google-oauth/gsc-sites", listGscSites);
router.get("/google-oauth/ga4-properties", listGa4Properties);
router.get("/google-oauth/gmail-labels", listGmailLabels);
router.get("/google-oauth/sheet-tabs", listSheetTabs);
router.get("/google-oauth/sheet-headers", fetchSheetHeaders);
router.get("/plugins/gsc-mcp/tools", listGscMcpTools);
router.post("/plugins/gsc-mcp/execute", executeGscMcpTool);
router.post("/plugins/gsc-mcp/intent", gscMcpIntentHints);
router.get("/plugins/mcp/providers", listMcpProviders);
router.get("/plugins/mcp/tools", listMcpTools);
router.get("/plugins/mcp/tools/:provider/:toolId", getMcpTool);
router.post("/plugins/mcp/tools/:provider/:toolId/execute", executeMcpTool);

// Part 14D.4 — unified + n8n import (before /:id)
router.post("/import/preview", previewWorkflowImport);
router.post("/import", commitWorkflowImport);
router.post("/import/n8n/preview", previewN8nImport);
router.post("/import/n8n", importN8nDraft);

// Callable / Error Workflow picker metadata — before /:id
router.get("/callable-targets", listCallableTargets);
router.get("/error-targets", listErrorTargets);

router.get("/", list);
router.post("/", validate(validateCreate), create);
router.get("/:id/runs", listRuns);
router.get("/:id/runs/:runId/lineage", getRunLineage);
router.get("/:id/runs/:runId/error-routing", getErrorRouting);
router.get(
  "/:id/runs/:runId/nodes/:nodeId/child-invocation",
  getChildInvocation
);
router.get("/:id/runs/:runId", getRun);
router.post("/:id/runs/:runId/cancel", cancelRun);
router.post("/:id/runs/:runId/resume", resumeRun);
router.post("/:id/runs", startRun);
router.get("/:id/editor-session", getEditorSession);
router.post("/:id/editor-session/invalidate", invalidateEditorSession);
router.post("/:id/runs/:runId/sync-editor-session", syncEditorSessionFromRun);
router.post("/:id/nodes/:nodeId/execute", executeNodeStep);
router.post("/:id/nodes/:nodeId/run-to", runToNode);
router.post("/:id/nodes/:nodeId/execute-previous", executePrevious);
router.get("/:id/nodes/:nodeId/input", getNodeInput);
router.post("/:id/nodes/:nodeId/expression-preview", previewExpression);
router.post("/:id/nodes/:nodeId/schedule-preview", previewScheduleOccurrences);
router.post("/:id/webhook/test", webhookTestTrigger);
router.post("/:id/webhook", webhookTrigger);
router.patch("/:id/error-workflow", setErrorWorkflow);

// Part 14A — Workflow Copilot (before generic /:id)
router.post("/:id/copilot/context", copilotContext);
router.post("/:id/copilot/plan", copilotPlan);
router.post("/:id/copilot/validate-plan", copilotValidatePlan);
router.post("/:id/copilot/apply-plan", copilotApplyPlan);
router.post("/:id/copilot/diagnose", copilotDiagnose);

router.get("/:id/export", exportWorkflowNative);
router.get("/:id", getById);
router.put("/:id", validate(validateUpdate), update);
router.delete("/:id", remove);

module.exports = router;
