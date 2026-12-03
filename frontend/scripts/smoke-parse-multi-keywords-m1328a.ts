/**
 * M13.2.8A — frontend multi-keyword parser (offline).
 */
import assert from "node:assert/strict";
import { parseMultiKeywords } from "../src/modules/workflows/parseMultiKeywords";

assert.deepEqual(
  parseMultiKeywords(
    "Looking for marketing agency, Need SEO expert | Marketing partner required"
  ),
  [
    "Looking for marketing agency",
    "Need SEO expert",
    "Marketing partner required",
  ]
);

assert.deepEqual(
  parseMultiKeywords("Hiring employees, Job vacancy | Offering services"),
  ["Hiring employees", "Job vacancy", "Offering services"]
);

assert.deepEqual(
  parseMultiKeywords(["A", "B | C", "a"]),
  ["A", "B", "C"]
);

assert.deepEqual(parseMultiKeywords(""), []);
assert.deepEqual(parseMultiKeywords(null), []);

console.log("M13.2.8A parseMultiKeywords PASS");
