/**
 * M13.2.4A — Excel (xlsxBuilder) header integrity regressions.
 * xlsxBuilder creates new workbooks only; it does not update existing Excel files.
 */
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { executeXlsxBuilder } = require("../services/workflowXlsxBuilder.service");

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

const decodeWorkbook = async (result) => {
  const b64 = result?.items?.[0]?.binary?.data?.data;
  assert.ok(b64, "expected binary workbook");
  const buf = Buffer.from(b64, "base64");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  return wb;
};

(async () => {
  console.log("\nM13.2.4A xlsxBuilder header integrity");

  await check("XLSX-1 headerRow enabled on empty-equivalent input writes titles", async () => {
    const out = await executeXlsxBuilder(
      {
        type: "xlsxBuilder",
        data: {
          fileName: "empty-headers.xlsx",
          sheets: [{ name: "Leads", headerRow: true, columnOrder: ["name", "url"] }],
        },
      },
      { inputItems: [] }
    );
    const wb = await decodeWorkbook(out);
    const ws = wb.getWorksheet("Leads");
    assert.equal(ws.getRow(1).getCell(1).value, "name");
    assert.equal(ws.getRow(1).getCell(2).value, "url");
    assert.equal(out.output.rowCounts[0], 1);
  });

  await check("XLSX-2 headerRow enabled with matching columns keeps order", async () => {
    const out = await executeXlsxBuilder(
      {
        type: "xlsxBuilder",
        data: {
          fileName: "match.xlsx",
          sheets: [
            {
              name: "Leads",
              headerRow: true,
              columnOrder: ["name", "url"],
            },
          ],
        },
      },
      {
        inputItems: [
          { json: { name: "Ada", url: "https://example.com/a" } },
          { json: { name: "Bob", url: "https://example.com/b" } },
        ],
      }
    );
    const wb = await decodeWorkbook(out);
    const ws = wb.getWorksheet("Leads");
    assert.equal(ws.getRow(1).getCell(1).value, "name");
    assert.equal(ws.getRow(2).getCell(1).value, "Ada");
    assert.equal(ws.getRow(3).getCell(2).value, "https://example.com/b");
    assert.equal(out.output.rowCounts[0], 3);
  });

  await check("XLSX-3 headerRow enabled with extra/mismatched keys uses columnOrder only", async () => {
    const out = await executeXlsxBuilder(
      {
        type: "xlsxBuilder",
        data: {
          fileName: "mismatch.xlsx",
          sheets: [
            {
              name: "Leads",
              headerRow: true,
              columnOrder: ["name", "url"],
            },
          ],
        },
      },
      {
        inputItems: [
          {
            json: {
              name: "Ada",
              url: "https://example.com/a",
              extra: "should-not-become-column",
            },
          },
        ],
      }
    );
    const wb = await decodeWorkbook(out);
    const ws = wb.getWorksheet("Leads");
    assert.equal(ws.getRow(1).cellCount, 2);
    assert.equal(ws.getRow(1).getCell(1).value, "name");
    assert.equal(ws.getRow(1).getCell(2).value, "url");
    assert.equal(ws.getRow(2).getCell(1).value, "Ada");
  });

  await check("XLSX-4 headerRow disabled writes data only", async () => {
    const out = await executeXlsxBuilder(
      {
        type: "xlsxBuilder",
        data: {
          fileName: "no-headers.xlsx",
          sheets: [
            {
              name: "Leads",
              headerRow: false,
              columnOrder: ["name", "url"],
            },
          ],
        },
      },
      {
        inputItems: [{ json: { name: "Ada", url: "https://example.com/a" } }],
      }
    );
    const wb = await decodeWorkbook(out);
    const ws = wb.getWorksheet("Leads");
    assert.equal(ws.getRow(1).getCell(1).value, "Ada");
    assert.equal(ws.getRow(1).getCell(2).value, "https://example.com/a");
    assert.equal(out.output.rowCounts[0], 1);
  });

  await check("XLSX-5 builder does not mutate formulas (new workbook only)", async () => {
    // Product surface creates a fresh workbook; there is no update-existing-Excel path.
    // Confirm we never open/merge into a prior workbook buffer.
    const src = require("node:fs").readFileSync(
      require("node:path").join(__dirname, "../services/workflowXlsxBuilder.service.js"),
      "utf8"
    );
    assert.doesNotMatch(src, /xlsx\.load|readFile|updateRow|mergeCells/i);
    assert.match(src, /new ExcelJS\.Workbook/);
  });

  console.log(`\nM13.2.4A Excel: ${passed} checks passed`);
  if (!process.exitCode) console.log("M13.2.4A EXCEL PASS");
  else console.error("M13.2.4A EXCEL FAIL");
  process.exit(process.exitCode || 0);
})();
