/**
 * M10.3.18 — frontend helpers for universal Sheets column mapping (offline).
 */
import assert from "node:assert/strict";
import {
  applyAutomaticSuggestions,
  collectIncomingFieldPaths,
  findDuplicateHeaders,
  parseBulkHeaders,
  suggestFieldForHeader,
} from "../src/modules/workflows/googleSheetsColumnMapping";

let passed = 0;
const check = (name: string, fn: () => void) => {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
};

console.log("\nM10.3.18 FE Google Sheets mapping helpers");

check("bulk paste comma/newline/tab", () => {
  assert.deepEqual(parseBulkHeaders("A, B\nC\tD,A"), ["A", "B", "C", "D"]);
});

check("duplicate header detection", () => {
  assert.deepEqual(findDuplicateHeaders(["Name", " name ", "Other"]), ["name"]);
});

check("nested field discovery skips _meta", () => {
  const paths = collectIncomingFieldPaths({
    content: "x",
    author: { name: "A", company: "C" },
    _meta: { provider: "x" },
  });
  assert.ok(paths.includes("content"));
  assert.ok(paths.includes("author.name"));
  assert.ok(paths.includes("author.company"));
  assert.ok(!paths.some((p) => p.startsWith("_meta")));
});

check("suggest exact / leaf match only", () => {
  const paths = ["author.name", "content", "sourcePostId"];
  assert.equal(suggestFieldForHeader("Author Name", paths), "author.name");
  assert.equal(suggestFieldForHeader("content", paths), "content");
  assert.equal(suggestFieldForHeader("Totally Unrelated", paths), null);
});

check("automatic suggest does not overwrite existing path", () => {
  const next = applyAutomaticSuggestions(
    [
      { header: "Author Name", source: "field", path: "custom.path" },
      { header: "Content", source: "blank", path: "" },
    ],
    ["author.name", "content"]
  );
  assert.equal(next[0]?.path, "custom.path");
  assert.equal(next[1]?.path, "content");
  assert.equal(next[1]?.source, "field");
});

console.log(`\nM10.3.18 FE checks passed: ${passed}`);
console.log(process.exitCode ? "M10.3.18 FE FAIL" : "M10.3.18 FE PASS (offline)");
process.exit(process.exitCode || 0);
