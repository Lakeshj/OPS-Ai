/**
 * M13.2.1 — Data Enrichment live verification readiness.
 *
 * DEFAULT: connectivity-only (no billable enrichment).
 *
 * Usage:
 *   node scripts/diagnose-data-enrichment-m1321-live.js
 *     → credential / Native connectivity checks only
 *
 *   ENRICHMENT_LIVE_APPROVED=1 node scripts/diagnose-data-enrichment-m1321-live.js --enrich=native
 *   ENRICHMENT_LIVE_APPROVED=1 node scripts/diagnose-data-enrichment-m1321-live.js --enrich=apify-profile
 *   ENRICHMENT_LIVE_APPROVED=1 node scripts/diagnose-data-enrichment-m1321-live.js --enrich=apify-company
 *   ENRICHMENT_LIVE_APPROVED=1 node scripts/diagnose-data-enrichment-m1321-live.js --enrich=apollo
 *   ENRICHMENT_LIVE_APPROVED=1 node scripts/diagnose-data-enrichment-m1321-live.js --enrich=hunter-find
 *   ENRICHMENT_LIVE_APPROVED=1 node scripts/diagnose-data-enrichment-m1321-live.js --enrich=hunter-verify
 *
 * Optional env:
 *   ENRICHMENT_WORKSPACE_ID, ENRICHMENT_APIFY_CREDENTIAL_ID,
 *   ENRICHMENT_APOLLO_CREDENTIAL_ID, ENRICHMENT_HUNTER_CREDENTIAL_ID,
 *   ENRICHMENT_PROFILE_URL, ENRICHMENT_COMPANY_URL, ENRICHMENT_DOMAIN,
 *   ENRICHMENT_FULL_NAME, ENRICHMENT_WORK_EMAIL
 *
 * Never prints API secrets. One lead max when --enrich is set.
 */
require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");

const APPROVED = String(process.env.ENRICHMENT_LIVE_APPROVED || "") === "1";
const args = process.argv.slice(2);
const enrichArg = args.find((a) => a.startsWith("--enrich="));
const enrichMode = enrichArg ? enrichArg.split("=")[1] : null;

const redact = (v) => {
  if (v == null) return v;
  if (typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(redact);
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (/token|secret|api[_-]?key|password|cookie|authorization/i.test(k)) {
      out[k] = "[redacted]";
    } else {
      out[k] = redact(val);
    }
  }
  return out;
};

const reportRow = (provider, fields) => {
  console.log(`\n=== ${provider} ===`);
  for (const [k, v] of Object.entries(fields)) {
    const text =
      typeof v === "object" ? JSON.stringify(redact(v), null, 2) : String(v);
    console.log(`  ${k}: ${text}`);
  }
};

const pickCredential = async (pool, type, preferredId, workspaceId) => {
  if (preferredId && workspaceId) {
    const [rows] = await pool.execute(
      `SELECT id, name, workspace_id, type FROM workflow_credentials
       WHERE id = ? AND workspace_id = ? AND type = ? LIMIT 1`,
      [preferredId, workspaceId, type]
    );
    if (rows[0]) return rows[0];
  }
  const params = [type];
  let sql = `SELECT id, name, workspace_id, type FROM workflow_credentials WHERE type = ?`;
  if (workspaceId) {
    sql += ` AND workspace_id = ?`;
    params.push(workspaceId);
  }
  sql += ` ORDER BY updated_at DESC LIMIT 5`;
  const [rows] = await pool.execute(sql, params);
  return rows[0] || null;
};

(async () => {
  const { pool } = require("../config/database");
  const credentials = require("../modules/workflows/credentials.service");
  const {
    getDataEnrichmentCatalog,
    executeDataEnrichmentNode,
    testApolloConnection,
    testHunterConnection,
  } = require("../services/workflowDataEnrichment.service");
  const {
    getApifyEnrichmentUsage,
  } = require("../services/dataEnrichment/providers/apify");
  const { enrichItems } = require("../services/dataEnrichment/execute");

  const catalog = getDataEnrichmentCatalog();
  console.log("M13.2.1 Data Enrichment — live readiness");
  console.log(
    `Mode: ${enrichMode ? `enrich=${enrichMode}` : "connectivity-only"} | APPROVED=${APPROVED}`
  );
  console.log(
    `Provider priority: default=${catalog.providerPriority.default}, primaryExternal=${catalog.providerPriority.primaryExternal}, optional=${catalog.providerPriority.optional.join(",")}`
  );

  const workspaceId =
    process.env.ENRICHMENT_WORKSPACE_ID ||
    process.env.WORKSPACE_ID ||
    null;

  const results = [];

  // --- OpsAi Native (always free; fixture lead) ---
  {
    const lead = {
      content: "Looking for SEO agency. Budget is ₹10,000/month retainer for 2 months.",
      author: { name: "Live Native Test", profileUrl: null, company: null },
      sourcePlatform: "linkedin",
      sourcePostUrl: "https://www.linkedin.com/posts/live-native-test",
    };
    const out = await enrichItems({
      items: [{ json: lead }],
      provider: "opsai_native",
      operation: "enrich_lead",
      enrichMissingOnly: true,
      allowLive: false,
      maxLeads: 1,
    });
    const row = out.items[0]?.json || {};
    reportRow("opsai_native", {
      connectionStatus: "N/A (no credential)",
      supportedOperations: "enrich_lead, enrich_person, enrich_company, extract_requirement_details",
      actualReturnedFields: Object.keys(row.requirement || {}).concat(
        Array.isArray(row.matchedCategories) ? ["matchedCategories"] : []
      ),
      dataAccuracy: row.requirement?.budget ? "budget extracted from content" : "partial",
      creditConsumption: "none",
      remainingLimitations: "No external profile/email/firmographics",
      liveStatus: "PASS (offline-equivalent local)",
    });
    results.push({ provider: "opsai_native", status: "PASS" });
  }

  // --- Apify connectivity ---
  {
    const row = await pickCredential(
      pool,
      "apify",
      process.env.ENRICHMENT_APIFY_CREDENTIAL_ID,
      workspaceId
    );
    if (!row) {
      reportRow("apify", {
        connectionStatus: "NOT TESTED — no apify credential found",
        supportedOperations: "enrich_lead, enrich_person, enrich_company",
        liveStatus: "NOT TESTED",
      });
      results.push({ provider: "apify", status: "NOT TESTED" });
    } else {
      const cred = await credentials.getForWorkspace(row.id, row.workspace_id);
      const usage = await getApifyEnrichmentUsage({
        credential: cred,
        forceRefresh: true,
      });
      reportRow("apify", {
        connectionStatus: usage.available
          ? "OK (usage APIs reachable)"
          : `FAILED: ${usage.reason || usage.code || "usage unavailable"}`,
        credentialName: row.name,
        supportedOperations: "enrich_lead, enrich_person, enrich_company",
        creditConsumption: usage.free
          ? `shared free usedUsd=${usage.free.usedUsd} remainingUsd=${usage.free.remainingUsd} limitUsd=${usage.free.limitUsd}`
          : usage.reason || "n/a",
        remainingLimitations:
          "Billable profile/company enrich requires ENRICHMENT_LIVE_APPROVED=1 --enrich=apify-profile|apify-company",
        liveStatus: usage.available ? "PASS (connectivity)" : "FAIL (connectivity)",
      });
      results.push({
        provider: "apify",
        status: usage.available ? "PASS" : "FAIL",
      });

      if (
        APPROVED &&
        (enrichMode === "apify-profile" || enrichMode === "apify-company")
      ) {
        const profileUrl =
          process.env.ENRICHMENT_PROFILE_URL ||
          "https://www.linkedin.com/in/williamhgates";
        const companyUrl =
          process.env.ENRICHMENT_COMPANY_URL ||
          "https://www.linkedin.com/company/microsoft";
        const isCompany = enrichMode === "apify-company";
        const lead = isCompany
          ? {
              author: { name: "Company Test", company: null },
              company: { linkedinUrl: companyUrl },
              sourcePlatform: "linkedin",
            }
          : {
              author: {
                name: null,
                headline: null,
                profileUrl,
                company: null,
                location: null,
              },
              sourcePlatform: "linkedin",
            };
        console.log(
          `\n[LIVE] Running one ${enrichMode} lookup (maxLeads=1, profileDepth=basic)…`
        );
        const live = await executeDataEnrichmentNode(
          {
            data: {
              dataProvider: "apify",
              operation: isCompany ? "enrich_company" : "enrich_person",
              selectedFields: isCompany
                ? [
                    "company.website",
                    "company.industry",
                    "company.employeeSize",
                    "company.description",
                    "company.annualTurnover",
                  ]
                : [
                    "author.headline",
                    "author.company",
                    "author.location",
                  ],
              enrichMissingOnly: true,
              profileDepth: "basic",
              apifyBillingMode: "free",
              apifyCredentialId: row.id,
              maxLeads: 1,
              maxExternalLookups: 1,
            },
          },
          {
            items: [{ json: lead }],
            workspaceId: row.workspace_id,
            allowLive: true,
          }
        );
        const json = live.items[0]?.json || {};
        reportRow(`apify:${enrichMode}`, {
          connectionStatus: "OK",
          actualReturnedFields: Object.keys(json.author || {})
            .map((k) => `author.${k}`)
            .concat(
              Object.keys(json.company || {}).map((k) => `company.${k}`)
            ),
          sample: {
            author: json.author || null,
            company: json.company || null,
          },
          report: live.meta?.report || null,
          liveStatus: live.meta?.report?.enriched ? "PASS" : "FAIL",
        });
      }
    }
  }

  // --- Apollo connectivity ---
  {
    const row = await pickCredential(
      pool,
      "apollo",
      process.env.ENRICHMENT_APOLLO_CREDENTIAL_ID,
      workspaceId
    );
    if (!row) {
      reportRow("apollo", {
        connectionStatus: "NOT TESTED — no apollo credential found",
        liveStatus: "NOT TESTED",
      });
      results.push({ provider: "apollo", status: "NOT TESTED" });
    } else {
      const cred = await credentials.getForWorkspace(row.id, row.workspace_id);
      const test = await testApolloConnection({ credential: cred });
      reportRow("apollo", {
        connectionStatus: test.ok ? "OK" : `FAILED: ${test.message || test.code}`,
        credentialName: row.name,
        supportedOperations:
          "enrich_lead, enrich_person, enrich_company, find_work_email",
        remainingLimitations:
          "Billable enrich requires ENRICHMENT_LIVE_APPROVED=1 --enrich=apollo",
        liveStatus: test.ok ? "PASS (connectivity)" : "FAIL (connectivity)",
      });
      results.push({ provider: "apollo", status: test.ok ? "PASS" : "FAIL" });

      if (APPROVED && enrichMode === "apollo") {
        const profileUrl = process.env.ENRICHMENT_PROFILE_URL || null;
        const fullName = process.env.ENRICHMENT_FULL_NAME || "Bill Gates";
        const domain = process.env.ENRICHMENT_DOMAIN || "microsoft.com";
        console.log("\n[LIVE] Running one Apollo people/org enrich (maxLeads=1)…");
        const live = await executeDataEnrichmentNode(
          {
            data: {
              dataProvider: "apollo",
              operation: "enrich_lead",
              selectedFields: [
                "author.headline",
                "author.company",
                "author.location",
                "company.website",
                "company.industry",
                "contact.workEmail",
              ],
              enrichMissingOnly: true,
              apolloCredentialId: row.id,
              maxLeads: 1,
              maxExternalLookups: 2,
              revealPersonalEmails: false,
              revealPhoneNumber: false,
            },
          },
          {
            items: [
              {
                json: {
                  author: {
                    name: fullName,
                    profileUrl,
                    company: null,
                    headline: null,
                    location: null,
                  },
                  company: { website: `https://${domain}` },
                  sourcePlatform: "linkedin",
                },
              },
            ],
            workspaceId: row.workspace_id,
            allowLive: true,
          }
        );
        reportRow("apollo:enrich", {
          sample: {
            author: live.items[0]?.json?.author || null,
            company: live.items[0]?.json?.company || null,
            contact: live.items[0]?.json?.contact || null,
          },
          report: live.meta?.report || null,
          liveStatus: live.meta?.report?.enriched ? "PASS" : "FAIL",
        });
      }
    }
  }

  // --- Hunter connectivity ---
  {
    const row = await pickCredential(
      pool,
      "hunter",
      process.env.ENRICHMENT_HUNTER_CREDENTIAL_ID,
      workspaceId
    );
    if (!row) {
      reportRow("hunter", {
        connectionStatus: "NOT TESTED — no hunter credential found",
        liveStatus: "NOT TESTED",
      });
      results.push({ provider: "hunter", status: "NOT TESTED" });
    } else {
      const cred = await credentials.getForWorkspace(row.id, row.workspace_id);
      const test = await testHunterConnection({ credential: cred });
      reportRow("hunter", {
        connectionStatus: test.ok ? "OK" : `FAILED: ${test.message || test.code}`,
        credentialName: row.name,
        usage: test.usage || null,
        supportedOperations:
          "find_work_email, verify_work_email, enrich_lead (email)",
        remainingLimitations:
          "Billable find/verify requires ENRICHMENT_LIVE_APPROVED=1 --enrich=hunter-find|hunter-verify",
        liveStatus: test.ok ? "PASS (connectivity)" : "FAIL (connectivity)",
      });
      results.push({ provider: "hunter", status: test.ok ? "PASS" : "FAIL" });

      if (
        APPROVED &&
        (enrichMode === "hunter-find" || enrichMode === "hunter-verify")
      ) {
        const isVerify = enrichMode === "hunter-verify";
        console.log(`\n[LIVE] Running one Hunter ${enrichMode} (maxLeads=1)…`);
        const live = await executeDataEnrichmentNode(
          {
            data: {
              dataProvider: "hunter",
              operation: isVerify ? "verify_work_email" : "find_work_email",
              selectedFields: ["contact.workEmail"],
              enrichMissingOnly: !isVerify,
              hunterCredentialId: row.id,
              maxLeads: 1,
              maxExternalLookups: 1,
            },
          },
          {
            items: [
              {
                json: {
                  author: {
                    name: process.env.ENRICHMENT_FULL_NAME || "Tim Cook",
                    company: "Apple",
                  },
                  company: {
                    website: `https://${process.env.ENRICHMENT_DOMAIN || "apple.com"}`,
                  },
                  contact: isVerify
                    ? {
                        workEmail:
                          process.env.ENRICHMENT_WORK_EMAIL ||
                          "tim@apple.com",
                      }
                    : null,
                  sourcePlatform: "linkedin",
                },
              },
            ],
            workspaceId: row.workspace_id,
            allowLive: true,
          }
        );
        reportRow(`hunter:${enrichMode}`, {
          sample: live.items[0]?.json?.contact || null,
          fieldMeta:
            live.items[0]?.json?._enrichment ||
            live.items[0]?.json?.enrichmentDetail ||
            null,
          report: live.meta?.report || null,
          liveStatus: live.meta?.report?.processed ? "PASS" : "FAIL",
        });
      }
    }
  }

  if (enrichMode && !APPROVED) {
    console.log(
      "\n[blocked] --enrich was requested but ENRICHMENT_LIVE_APPROVED≠1. No billable calls made."
    );
  }

  const summaryPath = path.join(
    __dirname,
    "fixtures/data-enrichment-m1321-live-summary.json"
  );
  const summary = {
    at: new Date().toISOString(),
    mode: enrichMode || "connectivity-only",
    approved: APPROVED,
    results,
  };
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
  console.log(`\nSummary written: ${summaryPath}`);
  console.log(
    "Results:",
    results.map((r) => `${r.provider}=${r.status}`).join(", ")
  );

  try {
    await pool.end?.();
  } catch {
    /* ignore */
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
