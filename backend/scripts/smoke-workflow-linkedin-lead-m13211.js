/**
 * M13.2.11 — Observation-mode relevance classification (offline).
 * Does not change discovery eligibility / counts vs existing buyer filter.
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

const {
  filterBuyerRelevance,
  scoreBuyerRelevance,
} = require("../services/linkedinLeadDiscovery/buyerRelevance");
const {
  buildRelevanceObservation,
  annotateRelevanceObservation,
  annotateDuplicateRequirementSuspects,
} = require("../services/linkedinLeadDiscovery/relevanceObservation");
const { normalizeLeadItem } = require("../services/linkedinLeadDiscovery/normalize");
const { applyExcludeKeywords, parseKeywordList } = require("../services/linkedinLeadDiscovery/excludeKeywords");
const {
  LEGACY_COMPAT_PATHS,
  SOCIALCHAMPS_MANDATORY_MAPPINGS,
} = require("../services/linkedinLeadDiscovery/outputContract");
const { mapApifyItems } = require("../services/linkedinLeadDiscovery/apify/mapResults");
const { dedupeRows } = require("../services/linkedinLeadDiscovery/nativeCollection/dedupe");

const fixturePath = path.join(
  __dirname,
  "fixtures/linkedin-lead-m10311-25posts.json"
);
const ninePath = path.join(__dirname, "fixtures/m1327-buyer-nine-posts.json");

const overbroadExcludeHints = (keywords) => {
  const list = parseKeywordList(keywords);
  const flags = [];
  for (const kw of list) {
    const n = String(kw || "").trim();
    const lower = n.toLowerCase();
    if (n.length <= 2) {
      flags.push({ keyword: n, risk: "too_short", note: "May exclude unrelated posts" });
    } else if (
      ["agency", "marketing", "seo", "leads", "digital", "business", "services"].includes(
        lower
      )
    ) {
      flags.push({
        keyword: n,
        risk: "high_frequency_term",
        note: "Common industry word — may remove genuine requirements",
      });
    } else if (/^(the|and|for|with|our|your)$/i.test(n)) {
      flags.push({ keyword: n, risk: "stopword", note: "Stopword exclusion is overbroad" });
    }
  }
  return { parsedCount: list.length, flags };
};

(async () => {
  console.log("\nM13.2.11 observation relevance + retention");

  await check("M13211-1 observation fields on accepted leads; counts unchanged", () => {
    const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
    const rawMapped = mapApifyItems(fixture.posts);
    const deduped = dedupeRows(rawMapped);
    const base = filterBuyerRelevance(deduped.rows, {
      sortBy: "recent",
      operation: "discover_by_category",
      categoryIds: ["digital_marketing", "seo"],
      maxResults: 25,
      qualificationMode: "candidates",
    });
    assert.equal(base.diagnostics.relevanceObservationMode, "observation");
    assert.equal(base.rows.length, base.diagnostics.acceptedCount);
    for (const row of base.rows) {
      assert.ok(["genuine", "potential", "irrelevant"].includes(row.relevanceStatus));
      assert.ok(String(row.relevanceReason || "").length > 0);
      assert.ok(Array.isArray(row.buyerIntentEvidence));
      assert.equal(typeof row.reviewRequired, "boolean");
      assert.equal(row.relevanceObservation?.doesNotAffectEligibility, true);
    }
  });

  await check("M13211-2 genuine buyers retained; agency outsourcing not auto-irrelevant", () => {
    const agencyOutsource = {
      content:
        "Our SEO agency is looking for a white-label partner to outsource overflow projects. Need a reliable vendor.",
      author: {
        name: "Peak Digital Agency",
        headline: "SEO Agency",
        profileUrl: "https://www.linkedin.com/company/peak-digital-sanitized",
      },
    };
    const scored = scoreBuyerRelevance(agencyOutsource);
    const obs = buildRelevanceObservation(agencyOutsource, scored);
    assert.ok(
      scored.classification === "direct_buyer" ||
        scored.classification === "partnership" ||
        scored.classification === "potential_buyer"
    );
    assert.notEqual(obs.relevanceStatus, "irrelevant");
  });

  await check("M13211-3 uncertain / potential stays reviewRequired; not a new reject", () => {
    const borderline = {
      content:
        "Our in-house team is stretched with SEO and paid ads this quarter. Open to external help.",
      author: { name: "Ops Lead", headline: "COO" },
    };
    const scored = scoreBuyerRelevance(borderline);
    const obs = buildRelevanceObservation(borderline, scored);
    if (obs.relevanceStatus === "potential") {
      assert.equal(obs.reviewRequired, true);
    }
    // Observation never filters — row would still be eligible under candidates if accepted.
    assert.ok(obs.relevanceObservation.doesNotAffectEligibility);
  });

  await check("M13211-4 geo / paid-lead flagged for review, not auto-rejected by observation", () => {
    const geo = {
      content:
        "Looking for a digital marketing agency for our SaaS product. Must be based in India only.",
      author: { name: "SaaS Founder", headline: "CEO" },
    };
    const obs = buildRelevanceObservation(geo);
    assert.ok(obs.buyerIntentEvidence.includes("geographic_restriction"));
    if (obs.relevanceStatus !== "irrelevant") {
      assert.equal(obs.reviewRequired, true);
    }
  });

  await check("M13211-5 duplicate requirement suspect (same author + content, different URLs)", () => {
    const a = {
      content: "Looking for SEO agency for ecommerce growth. Please recommend.",
      author: {
        name: "Same Person",
        profileUrl: "https://www.linkedin.com/in/same-person-sanitized",
      },
      sourcePostUrl: "https://www.linkedin.com/posts/same-person-sanitized-1",
      sourcePostId: "post-1",
    };
    const b = {
      ...a,
      sourcePostUrl: "https://www.linkedin.com/posts/same-person-sanitized-2",
      sourcePostId: "post-2",
    };
    const annotated = annotateDuplicateRequirementSuspects(
      annotateRelevanceObservation([a, b])
    );
    assert.equal(annotated[0].duplicateRequirementSuspect, false);
    assert.equal(annotated[1].duplicateRequirementSuspect, true);
    assert.equal(annotated[1].reviewRequired, true);
    assert.equal(annotated.length, 2);
  });

  await check("M13211-6 normalize preserves observation + SocialChamps mandatory paths", () => {
    const normalized = normalizeLeadItem({
      content: "Looking for marketing agency",
      relevanceStatus: "genuine",
      relevanceReason: "Direct buyer",
      buyerIntentEvidence: ["direct_buyer_language"],
      reviewRequired: false,
      leadId: "lead_x",
      serialNo: 3,
      matchedPhrases: [{ phrase: "Looking for marketing agency" }],
      executionDate: "2026-12-04T04:30:00.000Z",
      publishedAt: "2026-12-03T10:00:00.000Z",
    });
    assert.equal(normalized.relevanceStatus, "genuine");
    assert.equal(normalized.leadId, "lead_x");
    assert.equal(normalized.serialNo, 3);
    assert.ok(LEGACY_COMPAT_PATHS.includes("relevanceStatus"));
    assert.ok(LEGACY_COMPAT_PATHS.includes("serialNo"));
    assert.ok(LEGACY_COMPAT_PATHS.includes("leadId"));
    assert.ok(LEGACY_COMPAT_PATHS.includes("matchedPhrases"));
    const headers = SOCIALCHAMPS_MANDATORY_MAPPINGS.map((m) => m.header);
    for (const h of ["Sr. No.", "Unique ID", "Phrases", "Execution Date", "Post Date"]) {
      assert.ok(headers.includes(h), h);
    }
  });

  await check("M13211-7 m1327 nine-post fixture: includes stay genuine/potential", () => {
    const nine = JSON.parse(fs.readFileSync(ninePath, "utf8"));
    const mapped = mapApifyItems(nine.posts);
    const filtered = filterBuyerRelevance(mapped, {
      sortBy: "recent",
      operation: "discover_by_category",
      maxResults: 20,
      qualificationMode: "candidates",
    });
    const included = nine.posts.filter((p) => p.label === "include");
    for (const post of included) {
      const hit = filtered.rows.find((r) =>
        String(r.sourcePostUrl || "").includes(
          String(post.url || "").split("/").pop()
        )
      );
      assert.ok(hit, `expected include retained: ${post.url}`);
      assert.ok(
        hit.relevanceStatus === "genuine" || hit.relevanceStatus === "potential",
        hit.relevanceStatus
      );
    }
    // Observation must not drop any previously accepted include.
    assert.ok(filtered.rows.length >= included.length);
  });

  await check("M13211-8 exclude keyword parser + overbroad hint helper", () => {
    const sample =
      "agency, marketing, xx, Looking for clients, white label, India only leads";
    const audit = overbroadExcludeHints(sample);
    assert.equal(audit.parsedCount, 6);
    assert.ok(audit.flags.some((f) => f.keyword.toLowerCase() === "agency"));
    assert.ok(audit.flags.some((f) => f.keyword === "xx"));
    const applied = applyExcludeKeywords(
      [
        { json: { content: "Looking for SEO agency for healthcare" } },
        { json: { content: "We provide SEO services — hire us" } },
      ],
      { excludeKeywords: "hire us" }
    );
    assert.equal(applied.excludedCount, 1);
    assert.equal(applied.items.length, 1);
  });

  await check("M13211-9 proposed exclusions require approval (none activated)", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../services/linkedinLeadDiscovery/relevanceObservation.js"),
      "utf8"
    );
    assert.ok(src.includes("doesNotAffectEligibility"));
    assert.ok(src.includes("observation"));
    // Ensure observation module never calls filter / drop.
    assert.ok(!/filterBuyerRelevance\(/.test(src));
  });

  console.log(`\nM13.2.11: ${passed} checks passed`);
  if (process.exitCode) process.exit(process.exitCode);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
