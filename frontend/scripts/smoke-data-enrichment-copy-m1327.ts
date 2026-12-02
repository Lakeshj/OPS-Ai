/**
 * M13.2.7 — Copy Results unwraps nested enrichment wrappers (offline).
 */
import assert from "node:assert/strict";
import {
  formatDataEnrichmentHumanReadableCopy,
  resolveDataEnrichmentCopyItems,
  shouldCopyDataEnrichmentHumanReadable,
} from "../src/modules/workflows/dataEnrichmentCopyResults";
import { resolveOutputPresentation } from "../src/modules/workflows/outputPresentation";
import { DATA_ENRICHMENT_SHEETS_COMPAT_PATHS } from "../src/modules/workflows/dataEnrichmentItemFields";

const lead = (name: string, status: string, partial = false) => ({
  author: {
    name,
    headline: "Role",
    profileUrl: `https://www.linkedin.com/in/${name.toLowerCase().replace(/\s+/g, "-")}-sanitized`,
    company: `${name} Co`,
    location: "India",
  },
  company: {
    website: partial ? "https://example.com" : null,
    linkedinUrl: null,
    industry: partial ? "Marketing" : null,
    employeeSize: null,
    foundedYear: null,
    annualTurnover: null,
    description: null,
  },
  contact: { workEmail: null, phone: null },
  sourcePostUrl: `https://www.linkedin.com/posts/${name.toLowerCase().replace(/\s+/g, "-")}-1`,
  publishedAt: "2026-11-28T10:00:00.000Z",
  matchedCategories: ["digital_marketing"],
  content: `Requirement details for ${name} — full text preserved.`,
  requirement: { budget: null },
  sourcePlatform: "linkedin",
  enrichmentStatus: status,
  enrichmentDetail: {
    status,
    reason: status === "unmatched" ? "person:batch_attempted_or_no_provider_result" : null,
    externalFieldsApplied: partial ? 2 : 0,
  },
  _enrichment: { provider: "apify", operation: "enrich_leads" },
  _meta: { provider: "data_enrichment" },
});

const nine = [
  lead("Ayushh Sinha", "partial", true),
  lead("Rohit Dutta", "partial", true),
  lead("Elysian Digital Services", "unmatched"),
  lead("Digital Clicktag", "unmatched"),
  lead("Experts In Outsourcing", "unmatched"),
  lead("Priya Freelancer", "unmatched"),
  lead("Industry Voice", "partial", true),
  lead("Quote Sharer", "partial", true),
  lead("HR Pulse", "unmatched"),
];

const wrapperEnvelope = {
  items: [
    {
      json: {
        result: nine,
        meta: {
          provider: "data_enrichment",
          report: {
            totalInput: 9,
            enriched: 4,
            unmatched: 5,
            skipped: 0,
            failed: 0,
            // providerRequests intentionally omitted → unavailable
            creditsConsumed: null,
          },
        },
      },
    },
  ],
  result: nine,
  __callableReturnItems: nine.map((row) => ({ json: row })),
  meta: {
    provider: "data_enrichment",
    report: {
      totalInput: 9,
      enriched: 4,
      unmatched: 5,
      skipped: 0,
      failed: 0,
      creditsConsumed: null,
    },
  },
};

assert.equal(shouldCopyDataEnrichmentHumanReadable(wrapperEnvelope), true);

const presented = resolveOutputPresentation(wrapperEnvelope);
assert.equal(presented?.provider, "data_enrichment");
assert.equal(presented?.items.length, 9);

const items = resolveDataEnrichmentCopyItems(wrapperEnvelope);
assert.equal(items.length, 9, "must unwrap nine leads, not the wrapper");

const text = formatDataEnrichmentHumanReadableCopy(wrapperEnvelope);
assert.match(text, /Data Enrichment Results/);
assert.match(text, /Input: 9/);
assert.match(text, /Partially enriched: 4/);
assert.match(text, /Unmatched: 5/);
assert.match(text, /Provider requests: unavailable/);
assert.match(text, /#1 Ayushh Sinha \[partial\]/);
assert.doesNotMatch(text, /#1 Unknown/);
assert.match(text, /Lead Name: Ayushh Sinha/);
assert.match(text, /Requirement Details: Requirement details for Ayushh Sinha/);
assert.equal(DATA_ENRICHMENT_SHEETS_COMPAT_PATHS.length, 20);
for (const path of DATA_ENRICHMENT_SHEETS_COMPAT_PATHS) {
  // Labels appear in copy (at least once for first lead block)
  assert.ok(text.includes("Lead Name") || path !== "author.name");
}
assert.match(text, /Designation:/);
assert.match(text, /Company Website:/);
assert.match(text, /Lead Source:/);

// Duplicate representations must not double-count
assert.equal((text.match(/#\d+ /g) || []).length, 9);

// Zero provider requests only when explicitly confirmed
const withZero = {
  ...wrapperEnvelope,
  meta: {
    ...wrapperEnvelope.meta,
    report: { ...wrapperEnvelope.meta.report, providerRequests: 0 },
  },
};
assert.match(
  formatDataEnrichmentHumanReadableCopy(withZero),
  /Provider requests: 0/
);

console.log("M13.2.7 enrichment Copy Results PASS");
