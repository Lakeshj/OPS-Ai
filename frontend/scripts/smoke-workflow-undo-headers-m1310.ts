/**
 * M13.2.10 — single-step Undo + fetched header review helpers (offline).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  applyFetchedHeaderSelections,
  buildFetchedHeaderReview,
  type SheetsColumnMapping,
} from "../src/modules/workflows/googleSheetsColumnMapping";
import { suggestFieldFromDescriptors } from "../src/modules/workflows/itemFieldSchema";
import { LINKEDIN_LEAD_ITEM_FIELDS } from "../src/modules/workflows/linkedinLeadItemFields";

const historySrc = fs.readFileSync(
  path.join(
    process.cwd(),
    "src/modules/workflows/useWorkflowHistory.ts"
  ),
  "utf8"
);
assert.match(historySrc, /MAX_HISTORY = 1/);
assert.match(historySrc, /JSON\.parse\(JSON\.stringify/);
assert.doesNotMatch(historySrc, /canRedo/);
console.log("PASS undo history is single-step + immutable clone");

const existing: SheetsColumnMapping[] = [
  {
    header: "LinkedIn URL",
    source: "field",
    path: "sourcePostUrl",
    valueFormat: "original",
  },
  {
    header: "Post Date",
    source: "field",
    path: "publishedAt",
    valueFormat: "date_only",
    datePattern: "YYYY-MM-DD",
    timezone: "Asia/Kolkata",
  },
];

const fields = LINKEDIN_LEAD_ITEM_FIELDS.map((f) => ({
  ...f,
  origin: "declared" as const,
  available: true,
}));

const review = buildFetchedHeaderReview({
  headers: [
    { index: 0, columnLetter: "A", header: "Sr. No." },
    { index: 1, columnLetter: "B", header: "Unique ID" },
    { index: 2, columnLetter: "C", header: "LinkedIn URL" },
    { index: 3, columnLetter: "D", header: "  " },
    { index: 4, columnLetter: "E", header: "Company" },
    { index: 5, columnLetter: "F", header: "Company" },
    { index: 6, columnLetter: "G", header: "Phrases" },
    { index: 7, columnLetter: "H", header: "Execution Date" },
  ],
  existingMappings: existing,
  suggest: (h) => suggestFieldFromDescriptors(h, fields as never),
});

assert.equal(review.find((r) => r.header === "LinkedIn URL")?.alreadyMapped, true);
assert.equal(review.find((r) => r.trimmed === "")?.empty, true);
assert.equal(review.filter((r) => r.duplicate).length, 2);
assert.equal(review.find((r) => r.header === "Sr. No.")?.suggestedPath, "serialNo");
assert.equal(review.find((r) => r.header === "Unique ID")?.suggestedPath, "leadId");
assert.equal(
  review.find((r) => r.header === "Execution Date")?.suggestedPath,
  "executionDate"
);
assert.equal(review.find((r) => r.header === "Phrases")?.suggestedPath, "matchedPhrases");

const selected = review.map((r) => ({
  ...r,
  selected: !r.empty && !r.duplicate && !r.alreadyMapped,
}));
const next = applyFetchedHeaderSelections(existing, selected);
assert.equal(existing.length, 2);
assert.ok(next.length > existing.length);
const post = next.find((m) => m.header === "Post Date");
assert.equal(post?.datePattern, "YYYY-MM-DD");
assert.equal(post?.timezone, "Asia/Kolkata");
assert.ok(next.some((m) => m.header === "Sr. No." && m.path === "serialNo"));
assert.ok(next.some((m) => m.header === "Unique ID" && m.path === "leadId"));
assert.equal(next.filter((m) => m.header.toLowerCase() === "company").length, 0);

console.log("PASS fetched header review + apply preserves existing mappings");
console.log("PASS smoke-workflow-undo-headers-m1310");
