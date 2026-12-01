/**
 * M13.2.4 — Data Enrichment presentation wins over LinkedIn discovery.
 */
import assert from "node:assert/strict";
import { resolveOutputPresentation } from "../src/modules/workflows/outputPresentation";
import { isLinkedInLeadOutputJson } from "../src/modules/workflows/linkedinLeadOutputPresentation";
import { isDataEnrichmentOutputJson } from "../src/modules/workflows/dataEnrichmentOutputPresentation";
import { DATA_ENRICHMENT_SHEETS_COMPAT_PATHS } from "../src/modules/workflows/dataEnrichmentItemFields";

const enrichedItem = {
  author: {
    name: "Neha Kapoor",
    headline: "VP Marketing",
    profileUrl: "https://www.linkedin.com/in/neha",
    company: "BrightCart",
    location: "Mumbai",
  },
  company: {
    website: null,
    linkedinUrl: null,
    industry: null,
    employeeSize: null,
    foundedYear: null,
    annualTurnover: null,
    description: null,
  },
  contact: { workEmail: null, phone: null },
  sourcePostUrl: "https://www.linkedin.com/posts/neha-1",
  publishedAt: "2026-11-29",
  matchedCategories: ["seo"],
  content: "Looking for SEO agency",
  requirement: { budget: "₹15,000/month" },
  sourcePlatform: "linkedin",
  enrichmentStatus: "enriched",
  _enrichment: { provider: "apify", operation: "enrich_person" },
  _meta: { provider: "linkedin_lead_discovery" },
};

assert.equal(isDataEnrichmentOutputJson(enrichedItem), true);
assert.equal(isLinkedInLeadOutputJson(enrichedItem), false);
assert.equal(DATA_ENRICHMENT_SHEETS_COMPAT_PATHS.length, 20);

const presented = resolveOutputPresentation({
  items: [{ json: enrichedItem }],
  meta: { provider: "data_enrichment" },
});
assert.equal(presented?.provider, "data_enrichment");
if (!presented || presented.provider !== "data_enrichment") {
  throw new Error("expected data_enrichment presentation");
}
assert.match(String(presented.blocks[0]?.title || ""), /Data Enrichment/i);
assert.ok(presented.blocks.length >= 2);

console.log("M13.2.4 enrichment presentation PASS");
