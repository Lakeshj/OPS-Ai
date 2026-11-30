import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  listIanaTimezones,
  timezoneOptionLabel,
  resolveInitialScheduleTimezone,
} from "../src/modules/workflows/timezoneOptions";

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

console.log("\nM10.3.17 Schedule Trigger frontend");

check("M10317-F1 IANA list includes Asia/Kolkata and UTC", () => {
  const zones = listIanaTimezones();
  assert.ok(zones.includes("UTC"));
  assert.ok(zones.includes("Asia/Kolkata"));
});

check("M10317-F2 Offset label is readable", () => {
  const label = timezoneOptionLabel("Asia/Kolkata", new Date("2026-06-01T00:00:00Z"));
  assert.match(label, /Asia\/Kolkata|Kolkata/);
  assert.match(label, /UTC|GMT|\+/);
});

check("M10317-F3 Workflow timezone wins over browser for initial default", () => {
  assert.strictEqual(resolveInitialScheduleTimezone("UTC"), "UTC");
  assert.strictEqual(resolveInitialScheduleTimezone("Asia/Kolkata"), "Asia/Kolkata");
});

check("M10317-F4 Editor has friendly types and one timezone picker", () => {
  const editor = fs.readFileSync(
    path.join(__dirname, "../src/components/workflows/ScheduleRulesEditor.tsx"),
    "utf8"
  );
  assert.match(editor, /Run once/);
  assert.match(editor, /Daily/);
  assert.match(editor, /Weekly/);
  assert.match(editor, /Monthly/);
  assert.match(editor, /Every X minutes/);
  assert.match(editor, /Custom cron/);
  assert.match(editor, /TimezonePicker/);
  assert.match(editor, /Next runs/);
  assert.doesNotMatch(editor, /<Label className="text-xs">Timezone<\/Label>/);
});

check("M10317-F5 Duplicate inspector timezone field is hidden", () => {
  const schema = fs.readFileSync(
    path.join(__dirname, "../src/modules/workflows/nodeParameterSchemas.ts"),
    "utf8"
  );
  assert.match(schema, /name: "timezone"/);
  assert.match(schema, /type: "hidden"/);
});

check("M10317-F6 Output schema is not a hardcoded sample date", () => {
  const contract = fs.readFileSync(
    path.join(__dirname, "../src/modules/workflows/nodeContract.ts"),
    "utf8"
  );
  assert.doesNotMatch(contract, /September 1st 2026/);
  assert.doesNotMatch(contract, /Asia\/Calcutta \(UTC\+05:30\)/);
});

console.log(`\nM10.3.17 frontend checks passed: ${passed}`);
console.log(process.exitCode ? "M10.3.17 frontend FAIL" : "M10.3.17 frontend PASS");
process.exit(process.exitCode || 0);
