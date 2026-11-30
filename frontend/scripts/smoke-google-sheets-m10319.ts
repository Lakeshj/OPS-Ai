/**
 * M10.3.19 — field discovery + LinkedIn declared schema (offline).
 */
import assert from "node:assert/strict";
import {
  getDeclaredItemFields,
  LINKEDIN_SHEETS_COMPAT_PATHS,
  mergeItemFields,
  suggestFieldFromDescriptors,
} from "../src/modules/workflows/itemFieldSchema";
import { NODE_CONTRACTS } from "../src/modules/workflows/nodeContract";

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

console.log("\nM10.3.19 FE field discovery");

check("declared LinkedIn fields available before execution", () => {
  const declared = getDeclaredItemFields("linkedinLeadDiscovery");
  assert.ok(declared.length >= 20);
  const paths = new Set(declared.map((f) => f.path));
  for (const p of LINKEDIN_SHEETS_COMPAT_PATHS) {
    assert.ok(paths.has(p), `missing declared path ${p}`);
  }
  assert.ok(NODE_CONTRACTS.linkedinLeadDiscovery.itemOutputFields?.length);
});

check("merge declared + runtime without duplicates", () => {
  const declared = getDeclaredItemFields("linkedinLeadDiscovery");
  const merged = mergeItemFields({
    declared,
    sample: {
      author: { name: "A", customRuntime: "x" },
      content: "hello",
      extraRuntime: 1,
    },
    savedPaths: ["legacy.gone"],
  });
  const authorName = merged.find((f) => f.path === "author.name");
  assert.equal(authorName?.origin, "both");
  assert.equal(authorName?.sampleValue, "A");
  assert.ok(merged.some((f) => f.path === "extraRuntime" && f.origin === "runtime"));
  assert.ok(merged.some((f) => f.path === "legacy.gone" && f.available === false));
  assert.equal(merged.filter((f) => f.path === "author.name").length, 1);
});

check("suggest uses aliases / labels safely", () => {
  const fields = mergeItemFields({
    declared: getDeclaredItemFields("linkedinLeadDiscovery"),
  });
  assert.equal(suggestFieldFromDescriptors("Lead Name", fields), "author.name");
  assert.equal(
    suggestFieldFromDescriptors("LinkedIn Post URL", fields),
    "sourcePostUrl"
  );
  assert.equal(suggestFieldFromDescriptors("Budget", fields), "requirement.budget");
  assert.equal(suggestFieldFromDescriptors("Totally Unrelated XYZ", fields), null);
});

check("unrelated upstream has empty declared schema", () => {
  assert.deepEqual(getDeclaredItemFields("http"), []);
  assert.deepEqual(getDeclaredItemFields("manualTrigger" as never), []);
});

console.log(`\nM10.3.19 FE checks passed: ${passed}`);
console.log(process.exitCode ? "M10.3.19 FE FAIL" : "M10.3.19 FE PASS (offline)");
process.exit(process.exitCode || 0);
