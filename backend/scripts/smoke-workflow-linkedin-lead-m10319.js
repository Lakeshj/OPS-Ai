/**
 * M10.3.19 — LinkedIn output contract standardization (offline).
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
  console.log("\nM10.3.19 LinkedIn output schema + Sheets field discovery");

  const {
    normalizeLeadItem,
    extractExplicitBudget,
  } = require("../services/linkedinLeadDiscovery/normalize");
  const {
    SHEETS_COMPAT_PATHS,
    SOURCE_PLATFORM,
  } = require("../services/linkedinLeadDiscovery/outputContract");
  const { mapApifyItem } = require("../services/linkedinLeadDiscovery/apify/mapResults");
  const root = path.join(__dirname, "../..");

  const getPath = (obj, pathText) => {
    let cur = obj;
    for (const part of String(pathText).split(".")) {
      if (cur == null) return undefined;
      cur = cur[part];
    }
    return cur;
  };

  await check("M10319-L1 Exact 20 Sheets-compat paths declared", () => {
    assert.equal(SHEETS_COMPAT_PATHS.length, 20);
    assert.equal(SOURCE_PLATFORM, "linkedin");
    const expected = [
      "author.name",
      "author.headline",
      "author.profileUrl",
      "author.company",
      "company.website",
      "company.linkedinUrl",
      "contact.workEmail",
      "contact.phone",
      "author.location",
      "company.industry",
      "company.employeeSize",
      "company.foundedYear",
      "company.annualTurnover",
      "company.description",
      "sourcePostUrl",
      "publishedAt",
      "matchedCategories",
      "content",
      "requirement.budget",
      "sourcePlatform",
    ];
    assert.deepEqual([...SHEETS_COMPAT_PATHS], expected);
  });

  await check("M10319-L2 Normalize exposes all 20 paths without fabricating", () => {
    const row = normalizeLeadItem(
      {
        sourcePostId: "urn:1",
        sourcePostUrl: "https://www.linkedin.com/feed/update/urn:1",
        content: "Looking for an SEO agency. Budget around $5k this quarter.",
        publishedAt: "2026-03-01T00:00:00.000Z",
        author: {
          name: "Alex",
          headline: "VP Marketing",
          profileUrl: "https://www.linkedin.com/in/alex",
          company: "Northwind",
          location: "Austin, TX",
        },
        matchedCategoryIds: ["seo"],
      },
      { provider: "opsai_native", queries: ["Looking for SEO agency"] }
    );
    assert.equal(row.sourcePlatform, "linkedin");
    assert.equal(row.author.company, "Northwind");
    assert.equal(row.author.location, "Austin, TX");
    assert.equal(row.requirement.budget, "$5k");
    assert.equal(row.company, null);
    assert.equal(row.contact, null);
    // Populated paths
    assert.equal(getPath(row, "author.name"), "Alex");
    assert.equal(getPath(row, "author.headline"), "VP Marketing");
    assert.equal(getPath(row, "author.profileUrl"), "https://www.linkedin.com/in/alex");
    assert.equal(getPath(row, "author.company"), "Northwind");
    assert.equal(getPath(row, "author.location"), "Austin, TX");
    assert.equal(getPath(row, "sourcePostUrl"), "https://www.linkedin.com/feed/update/urn:1");
    assert.equal(getPath(row, "publishedAt"), "2026-03-01T00:00:00.000Z");
    assert.ok(Array.isArray(getPath(row, "matchedCategories")));
    assert.ok(String(getPath(row, "content")).includes("SEO"));
    assert.equal(getPath(row, "requirement.budget"), "$5k");
    assert.equal(getPath(row, "sourcePlatform"), "linkedin");
    // Unavailable enrichment paths stay null/undefined — not fabricated
    assert.equal(getPath(row, "company.website"), undefined);
    assert.equal(getPath(row, "contact.workEmail"), undefined);
    assert.equal(row.qualifiedLead, false);
    assert.equal(row.dataProvider, "opsai_native");
    for (const p of SHEETS_COMPAT_PATHS) {
      getPath(row, p); // resolvable; may be null/undefined when unavailable
    }
  });

  await check("M10319-L3 Budget extraction only when explicit", () => {
    assert.equal(extractExplicitBudget("We need SEO help soon"), null);
    assert.equal(
      extractExplicitBudget("Our budget is approximately $12,000 USD"),
      "$12,000 USD"
    );
    assert.equal(
      extractExplicitBudget("Budget around $5k this quarter."),
      "$5k"
    );
  });

  await check("M10319-L4 Company/contact only from genuine source fields", () => {
    const row = normalizeLeadItem({
      content: "Need a partner",
      author: { name: "Sam", company: "Atlas" },
      company: {
        website: "https://atlas.example",
        linkedinUrl: "https://www.linkedin.com/company/atlas",
        industry: "Retail",
      },
      contact: { workEmail: "ops@atlas.example", phone: "+1-555-0100" },
    });
    assert.equal(row.author.company, "Atlas");
    assert.equal(row.company.website, "https://atlas.example");
    assert.equal(row.company.linkedinUrl, "https://www.linkedin.com/company/atlas");
    assert.equal(row.contact.workEmail, "ops@atlas.example");
    // Personal /in/ URL must not become company.linkedinUrl
    const bad = normalizeLeadItem({
      content: "x",
      author: { name: "A" },
      companyUrl: "https://www.linkedin.com/in/person",
    });
    assert.equal(bad.company, null);
  });

  await check("M10319-L5 Apify mapper passes location/company/contact when present", () => {
    const mapped = mapApifyItem({
      source: "post-search",
      postId: "p1",
      url: "https://www.linkedin.com/feed/update/p1",
      content: "Need agency",
      authorFullName: "Priya",
      authorHeadline: "Growth",
      authorProfileUrl: "https://www.linkedin.com/in/priya",
      authorCompany: "Harbor",
      authorLocation: "Mumbai",
      companyWebsite: "https://harbor.example",
      companyLinkedInUrl: "https://www.linkedin.com/company/harbor",
      workEmail: "team@harbor.example",
    });
    assert.equal(mapped.author.location, "Mumbai");
    assert.equal(mapped.company.website, "https://harbor.example");
    assert.equal(mapped.contact.workEmail, "team@harbor.example");
    const normalized = normalizeLeadItem(mapped, { provider: "apify" });
    assert.equal(normalized.sourcePlatform, "linkedin");
    assert.equal(normalized.company.website, "https://harbor.example");
  });

  await check("M10319-L6 Catalog exposes sheetsCompatPaths", () => {
    const {
      getLinkedInLeadDiscoveryCatalog,
    } = require("../services/workflowLinkedInLeadDiscovery.service");
    const cat = getLinkedInLeadDiscoveryCatalog();
    assert.equal(cat.sheetsCompatPaths.length, 20);
    assert.equal(cat.sourcePlatform, "linkedin");
  });

  await check("M10319-L7 FE declared fields include exact 20 paths", () => {
    const fe = fs.readFileSync(
      path.join(root, "frontend/src/modules/workflows/linkedinLeadItemFields.ts"),
      "utf8"
    );
    for (const p of SHEETS_COMPAT_PATHS) {
      assert.match(fe, new RegExp(`path: "${p.replace(/\./g, "\\.")}"`));
    }
    const contract = fs.readFileSync(
      path.join(root, "frontend/src/modules/workflows/nodeContract.ts"),
      "utf8"
    );
    assert.match(contract, /itemOutputFields/);
    assert.match(contract, /LINKEDIN_LEAD_ITEM_FIELDS/);
  });

  await check("M10319-L8 UI selector + 65:35 Sheets mapping present", () => {
    const selector = fs.readFileSync(
      path.join(root, "frontend/src/components/workflows/ItemFieldSelector.tsx"),
      "utf8"
    );
    assert.match(selector, /Search label or path/);
    assert.match(selector, /Enter custom path/);
    const sheets = fs.readFileSync(
      path.join(
        root,
        "frontend/src/components/workflows/params/GoogleSheetsColumnMappingField.tsx"
      ),
      "utf8"
    );
    assert.match(sheets, /basis-\[65%\]/);
    assert.match(sheets, /basis-\[35%\]/);
    assert.match(sheets, /ItemFieldSelector/);
    assert.match(sheets, /Refresh Fields/);
    assert.match(sheets, /getDeclaredItemFields/);
    assert.doesNotMatch(sheets, /hardcode LinkedIn|Lead Name.*author\.name.*fixed/i);
  });

  await check("M10319-L9 Isolation: Meta/X/Sheets executor untouched for LinkedIn schema", () => {
    const sheets = fs.readFileSync(
      path.join(__dirname, "../services/workflowGoogleNodes.service.js"),
      "utf8"
    );
    assert.doesNotMatch(sheets, /author\.headline|requirement\.budget|SHEETS_COMPAT_PATHS/);
    const meta = fs.readFileSync(
      path.join(__dirname, "../services/workflowMetaLeadDiscovery.service.js"),
      "utf8"
    );
    assert.doesNotMatch(meta, /SHEETS_COMPAT_PATHS/);
  });

  console.log(`\nM10.3.19 LinkedIn checks passed: ${passed}`);
  console.log(process.exitCode ? "M10.3.19 LinkedIn FAIL" : "M10.3.19 LinkedIn PASS (offline)");
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
