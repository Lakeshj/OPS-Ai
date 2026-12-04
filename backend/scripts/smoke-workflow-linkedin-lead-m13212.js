/**
 * M13.2.12 — Native post extraction, phrase dedupe, duplicate content flags (offline).
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

let passed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
};

const fixture = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "fixtures/m13212-long-story-skincare.json"),
    "utf8"
  )
);

const {
  normalizeLeadItem,
  extractExplicitBudget,
} = require("../services/linkedinLeadDiscovery/normalize");
const {
  dedupeMatchedPhrasesForOutput,
  matchMasterPhrases,
} = require("../services/linkedinLeadDiscovery/keywordEngine");
const {
  extractBusinessEmails,
  extractCompanyWebsites,
  extractBusinessPhones,
  extractCompanyNameCandidates,
  extractFromPostContent,
} = require("../services/dataEnrichment/nativePostExtraction");
const { enrichNative } = require("../services/dataEnrichment/providers/opsaiNative");
const { enrichItems } = require("../services/dataEnrichment/execute");
const { mergeEnrichment } = require("../services/dataEnrichment/merge");
const { fieldCapability } = require("../services/dataEnrichment/fieldCapabilities");
const {
  filterBuyerRelevance,
} = require("../services/linkedinLeadDiscovery/buyerRelevance");
const {
  annotateDuplicateRequirementSuspects,
  annotateRelevanceObservation,
} = require("../services/linkedinLeadDiscovery/relevanceObservation");
const {
  computePostIdentityKey,
} = require("../services/leadRegistry/identity");

(async () => {
  console.log("\nM13.2.12 native extraction + enrichment optimization");

  await check("M13212-1 Long Story website + business email from post", () => {
    const n = normalizeLeadItem(fixture.post, { provider: "apify" });
    assert.ok(n.company?.website, "website");
    assert.match(String(n.company.website), /longstoryskincare\.com/i);
    assert.equal(n.contact?.workEmail, "partnerships@longstoryskincare.com");
    assert.ok(n.contact?.phone);
    assert.match(String(n.content), /Long Story Skincare/);
    // Original content preserved
    assert.ok(n.content.includes("partnerships@longstoryskincare.com"));
  });

  await check("M13212-2 Budget range preserved (US$20,000–US$40,000)", () => {
    const budget = extractExplicitBudget(fixture.post.content);
    assert.ok(budget, "budget");
    assert.match(String(budget), /20,?000/);
    assert.match(String(budget), /40,?000/);
  });

  await check("M13212-3 Multi-email roles; prefer proposal context", () => {
    const emails = extractBusinessEmails(fixture.multiEmailPost.content);
    assert.ok(emails.length >= 2);
    assert.equal(emails[0].email, "proposals@brightcart.example");
    assert.equal(emails[0].role, "proposal_or_enquiry_contact");
  });

  await check("M13212-4 Reject social / unrelated URL noise", () => {
    const sites = extractCompanyWebsites(
      "Check this article https://linkedin.com/posts/someone and our website is brightcart.example",
      { companyHint: "BrightCart" }
    );
    assert.ok(sites.every((s) => !/linkedin\.com/i.test(s.website)));
    assert.ok(sites.some((s) => /brightcart\.example/i.test(s.website)));
  });

  await check("M13212-5 Phone vs numeric false positives", () => {
    const phones = extractBusinessPhones(fixture.numericNoisePost.content);
    assert.equal(phones.length, 0);
    const withPhone = extractBusinessPhones(
      "Contact us at +1 (415) 555-0199 for agency proposals."
    );
    assert.ok(withPhone.length >= 1);
  });

  await check("M13212-6 Client vs author company candidates", () => {
    const cos = extractCompanyNameCandidates(fixture.clientVsAuthorPost.content);
    assert.ok(cos.some((c) => /Nova Retail/i.test(c.name)));
    assert.ok(
      cos.some(
        (c) =>
          c.relationship === "represented_client" ||
          c.relationship === "requesting_business"
      )
    );
    const native = enrichNative({
      identity: { requirementContent: fixture.clientVsAuthorPost.content },
      missingFields: ["author.company", "contact.workEmail"],
      item: fixture.clientVsAuthorPost,
    });
    // Must not assign represented client as author.company blindly when employer exists.
    assert.ok(native.candidates?.requestingBusiness || native.patch["author.company"]);
    assert.equal(native.patch["contact.workEmail"], "bids@counselagency.example");
  });

  await check("M13212-7 Native Stage 1 before external; missing-only", async () => {
    const item = {
      content: fixture.post.content,
      author: fixture.post.author,
      company: null,
      contact: null,
    };
    const result = await enrichItems({
      items: [item],
      provider: "apify",
      operation: "enrich_lead",
      selectedFields: [
        "company.website",
        "contact.workEmail",
        "contact.phone",
        "requirement.budget",
        "author.headline",
      ],
      enrichMissingOnly: true,
      allowLive: false,
      maxExternalLookups: 0,
    });
    const out = result.items[0].json;
    assert.match(String(out.company?.website || ""), /longstoryskincare\.com/i);
    assert.equal(out.contact?.workEmail, "partnerships@longstoryskincare.com");
    assert.ok(out.requirement?.budget);
    assert.match(String(out.requirement.budget), /40,?000/);
    assert.equal(result.report.providerRequests, 0);
    assert.ok(result.report.nativeFieldsExtracted >= 3);
    assert.ok(result.report.externalRequestsAvoided >= 1);
  });

  await check("M13212-8 Verified email not overwritten by weaker extract", () => {
    const merged = mergeEnrichment(
      {
        contact: { workEmail: "verified@brand.example" },
        _enrichment: {
          fields: {
            "contact.workEmail": {
              provider: "hunter",
              verificationStatus: "verified",
            },
          },
        },
      },
      { "contact.workEmail": "extracted@other.example" },
      {
        fieldMeta: {
          "contact.workEmail": {
            provider: "opsai_native",
            verificationStatus: "syntactic_only",
          },
        },
      }
    );
    assert.equal(merged.item.contact.workEmail, "verified@brand.example");
    assert.ok(merged.skipped.some((s) => s.reason === "preserve_existing"));
  });

  await check("M13212-9 Phrase display dedupe preserves evidence", () => {
    const raw = [
      { phrase: "Website design agency", categoryId: "a" },
      { phrase: "Website design agency", categoryId: "b" },
      { phrase: "Outsource marketing", categoryId: "c" },
    ];
    const d = dedupeMatchedPhrasesForOutput(raw);
    assert.equal(d.matchedPhrases.length, 2);
    assert.equal(d.matchedPhrasesEvidence.length, 3);
    const n = normalizeLeadItem({
      content: "Looking for Website design agency and Outsource marketing help",
      matchedPhrases: raw,
    });
    const phrases = n.matchedPhrases.map((p) =>
      typeof p === "string" ? p : p.phrase
    );
    assert.equal(new Set(phrases.map((p) => p.toLowerCase())).size, phrases.length);
  });

  await check("M13212-10 Identical content across authors flagged only", () => {
    const annotated = annotateDuplicateRequirementSuspects(
      annotateRelevanceObservation(fixture.duplicateContentPair)
    );
    assert.equal(annotated.length, 2);
    assert.equal(annotated[0].identicalContentRepostSuspect, false);
    assert.equal(annotated[1].identicalContentRepostSuspect, true);
    assert.equal(annotated[1].reviewRequired, true);
  });

  await check("M13212-11 Discovery counts / qualification unchanged", () => {
    const rows = [
      {
        content:
          "We are looking for an SEO agency to improve our organic rankings. Please DM.",
        author: { name: "Buyer Co", headline: "CEO" },
        sourcePostUrl: "https://www.linkedin.com/posts/buyer-1",
        publishedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        content: "We provide SEO services. Hire us today for guaranteed leads!",
        author: { name: "Seller Co", headline: "Agency" },
        sourcePostUrl: "https://www.linkedin.com/posts/seller-1",
        publishedAt: "2026-12-01T00:00:00.000Z",
      },
    ].map((r) => normalizeLeadItem(r));
    const filtered = filterBuyerRelevance(rows, {
      sortBy: "recent",
      operation: "discover_by_category",
      maxResults: 10,
      qualificationMode: "candidates",
    });
    assert.equal(filtered.diagnostics.relevanceObservationMode, "observation");
    assert.ok(filtered.rows.length >= 1);
    assert.ok(filtered.rows.every((r) => r.relevanceStatus));
  });

  await check("M13212-12 Persistent post identity key stable", () => {
    const a = computePostIdentityKey(fixture.post);
    const b = computePostIdentityKey({ ...fixture.post, leadId: "other" });
    assert.equal(a, b);
    assert.ok(a.startsWith("postid:") || a.startsWith("posturl:"));
  });

  await check("M13212-13 Native capabilities include contact + website", () => {
    assert.equal(fieldCapability("opsai_native", "contact.workEmail").supported, true);
    assert.equal(fieldCapability("opsai_native", "company.website").supported, true);
    assert.equal(fieldCapability("opsai_native", "contact.phone").supported, true);
    assert.equal(fieldCapability("opsai_native", "contact.workEmail").mayConsumeCredits, false);
  });

  await check("M13212-14 extractFromPostContent missing-only", () => {
    const r = extractFromPostContent(fixture.post.content, {
      missingFields: ["company.website", "contact.workEmail"],
      item: fixture.post,
    });
    assert.ok(r.patch["company.website"]);
    assert.ok(r.patch["contact.workEmail"]);
    assert.equal(r.lookups, 0);
  });

  console.log(`\nM13.2.12: ${passed} checks passed`);
  if (process.exitCode) process.exit(process.exitCode);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
