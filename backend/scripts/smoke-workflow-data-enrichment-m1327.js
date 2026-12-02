/**
 * M13.2.7 — Company identity integrity + buyer qualification (offline).
 * No live Apify / Sheets / cache writes to production.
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

(async () => {
  console.log("\nM13.2.7 Company identity + buyer qualification");

  const companyFx = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "fixtures/m1327-company-identity.json"),
      "utf8"
    )
  );
  const buyerFx = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "fixtures/m1327-buyer-nine-posts.json"),
      "utf8"
    )
  );

  const {
    pickCompanyRow,
    companyIdentitiesMatch,
    companySlugFromUrl,
    COMPANY_FIELDS_KEY,
  } = require("../services/dataEnrichment/apifyBatch");
  const { enrichApify } = require("../services/dataEnrichment/providers/apify");
  const { mapApifyItems } = require("../services/linkedinLeadDiscovery/apify/mapResults");
  const {
    filterBuyerRelevance,
    scoreBuyerRelevance,
  } = require("../services/linkedinLeadDiscovery/buyerRelevance");
  const { normalizeLeadItems } = require("../services/linkedinLeadDiscovery/normalize");

  await check("M1327-1 companySlug strips /about /posts", () => {
    assert.equal(
      companySlugFromUrl(
        "https://www.linkedin.com/company/elysian-digital-services/about"
      ),
      "elysian-digital-services"
    );
    assert.equal(
      companySlugFromUrl(
        "https://www.linkedin.com/company/digital-clicktag/posts/"
      ),
      "digital-clicktag"
    );
  });

  await check("M1327-2 never match empty publicId / array position", () => {
    const shuffled = companyFx.shuffledDataset;
    const clicktag = pickCompanyRow(
      shuffled,
      "https://www.linkedin.com/company/digital-clicktag/"
    );
    const elysian = pickCompanyRow(
      shuffled,
      "https://www.linkedin.com/company/elysian-digital-services/"
    );
    const experts = pickCompanyRow(
      shuffled,
      "https://www.linkedin.com/company/experts-in-outsourcing/"
    );
    assert.equal(clicktag?.name, "Digital Clicktag");
    assert.equal(elysian?.name, "Elysian Digital Services");
    assert.equal(experts?.name, "Experts In Outsourcing");
    assert.notEqual(clicktag?.website, elysian?.website);
  });

  await check("M1327-3 single Elysian result does not apply to other companies", () => {
    const only = companyFx.singleElysianOnly;
    assert.equal(
      pickCompanyRow(
        only,
        "https://www.linkedin.com/company/elysian-digital-services/"
      )?.name,
      "Elysian Digital Services"
    );
    assert.equal(
      pickCompanyRow(
        only,
        "https://www.linkedin.com/company/digital-clicktag/"
      ),
      null
    );
    assert.equal(
      pickCompanyRow(
        only,
        "https://www.linkedin.com/company/experts-in-outsourcing/"
      ),
      null
    );
  });

  await check("M1327-4 conflicting identifiers rejected", () => {
    assert.equal(
      companyIdentitiesMatch(
        "https://www.linkedin.com/company/sankalp-multispeciality-hospital/",
        companyFx.conflictingRow
      ),
      false
    );
    assert.equal(
      companyIdentitiesMatch(
        "https://www.linkedin.com/company/elysian-digital-services/",
        companyFx.conflictingRow
      ),
      true
    );
  });

  await check("M1327-5 personal employer vs Elysian contamination", async () => {
    const hospital = companyFx.personalEmployer;
    const missing = [
      "company.website",
      "company.industry",
      "company.description",
      "company.foundedYear",
      "company.employeeSize",
      "company.linkedinUrl",
    ];
    const good = await enrichApify({
      identity: {
        personLinkedInUrl: "https://www.linkedin.com/in/ayushh-sinha-sanitized",
        companyLinkedInUrl:
          "https://www.linkedin.com/company/sankalp-multispeciality-hospital/",
        person: { status: "resolved" },
        company: { status: "resolved" },
      },
      missingFields: missing,
      workspaceId: "ws-m1327-offline",
      allowLive: false,
      fixtureCompany: hospital,
    });
    assert.equal(good.patch["company.website"], "https://sankalphospital.example");
    assert.ok(good.statuses.some((s) => s.kind === "company" && s.status === "matched"));

    const contaminated = await enrichApify({
      identity: {
        personLinkedInUrl: "https://www.linkedin.com/in/ayushh-sinha-sanitized",
        companyLinkedInUrl:
          "https://www.linkedin.com/company/sankalp-multispeciality-hospital/",
        person: { status: "resolved" },
        company: { status: "resolved" },
      },
      missingFields: missing,
      workspaceId: "ws-m1327-offline-b",
      allowLive: false,
      fixtureCompany: companyFx.conflictingRow,
    });
    assert.equal(contaminated.patch["company.website"], undefined);
    assert.ok(
      contaminated.statuses.some(
        (s) =>
          s.kind === "company" &&
          (s.status === "unmatched" || s.reason === "identity_mismatch")
      )
    );
  });

  await check("M1327-6 company cache fieldsKey is firmographics:v2", () => {
    assert.equal(COMPANY_FIELDS_KEY, "firmographics:v2");
  });

  await check("M1327-7 missing company result stays unmatched", () => {
    assert.equal(
      pickCompanyRow([], "https://www.linkedin.com/company/digital-clicktag/"),
      null
    );
  });

  const mapped = mapApifyItems(buyerFx.posts);
  assert.equal(mapped.length, 9);

  await check("M1327-8 qualified mode keeps 2 genuine buyers only", () => {
    const out = filterBuyerRelevance(mapped, {
      sortBy: "relevant",
      operation: "discover_by_category",
      qualificationMode: "qualified",
      categoryIds: ["digital_marketing"],
      maxResults: 25,
    });
    const names = out.rows.map((r) => r.author?.name);
    console.log(`       qualified accepted=${names.join(", ") || "(none)"}`);
    assert.equal(out.rows.length, 2);
    assert.ok(names.includes("Ayushh Sinha"));
    assert.ok(names.includes("Rohit Dutta"));
    assert.ok(out.rows.every((r) => r.qualifiedLead === true));
    assert.ok(out.diagnostics.competitorPromotionsExcluded >= 3);
  });

  await check("M1327-9 candidates mode distinguishes qualified vs candidate", () => {
    const out = filterBuyerRelevance(mapped, {
      sortBy: "recent",
      operation: "discover_by_category",
      qualificationMode: "candidates",
      categoryIds: ["digital_marketing"],
      maxResults: 25,
    });
    assert.ok(out.rows.length >= 2);
    assert.ok(out.rows.every((r) => r.candidateOpportunity === true));
    const promoAuthors = [
      "Elysian Digital Services",
      "Digital Clicktag",
      "Priya Freelancer",
      "Industry Voice",
      "Quote Sharer",
      "Experts In Outsourcing",
      "HR Pulse",
    ];
    for (const name of promoAuthors) {
      assert.ok(
        !out.rows.some((r) => r.author?.name === name),
        `promo should stay excluded: ${name}`
      );
    }
    const scoredAyushh = scoreBuyerRelevance(
      mapped.find((r) => /Ayushh/i.test(r.author?.name || ""))
    );
    assert.equal(scoredAyushh.classification, "direct_buyer");
  });

  await check("M1327-10 normalize preserves qualifiedLead", () => {
    const filtered = filterBuyerRelevance(mapped, {
      sortBy: "relevant",
      operation: "discover_by_category",
      qualificationMode: "qualified",
      maxResults: 25,
    });
    const items = normalizeLeadItems(filtered.rows, {
      provider: "apify",
      operation: "discover_by_category",
    });
    assert.equal(items.length, 2);
    assert.ok(items.every((i) => i.qualifiedLead === true));
    assert.ok(items.every((i) => i.candidateOpportunity === true));
  });

  console.log(`\nM13.2.7 backend: ${passed} checks passed`);
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
