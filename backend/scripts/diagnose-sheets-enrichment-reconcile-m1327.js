/**
 * M13.2.7 — Read-only Google Sheets vs enrichment reconciliation by sourcePostUrl.
 * Does NOT overwrite or clear spreadsheet cells.
 *
 * Usage (prod host with Sheets OAuth + spreadsheet id):
 *   SHEETS_RECONCILE=1 SPREADSHEET_ID=... SHEET_NAME=... \
 *   WORKFLOW_RUN_ID=... node scripts/diagnose-sheets-enrichment-reconcile-m1327.js
 *
 * Offline default: prints blocked status + expected process.
 */
require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const main = async () => {
  if (process.env.SHEETS_RECONCILE !== "1") {
    console.log(
      JSON.stringify(
        {
          status: "BLOCKED_OFFLINE",
          reason:
            "Sheets reconciliation requires SHEETS_RECONCILE=1 plus spreadsheet credentials on an authorized host.",
          process: [
            "Load enrichment execution items (result[] / __callableReturnItems).",
            "Index by sourcePostUrl.",
            "Read spreadsheet rows; match LinkedIn Post URL column to sourcePostUrl.",
            "Flag rows where Company Website/Industry/Description/Year/Employee Size match a different company than author.company / company LinkedIn URL.",
            "Report only — preserve Status and valid cells; no auto-write.",
          ],
          knownContaminationSignature:
            "Elysian Digital Services firmographics applied to Digital Clicktag, Experts In Outsourcing, and Ayushh Sinha/Sankalp rows.",
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  console.error(
    "Live Sheets reconcile path not auto-executed in this offline package. Run on authorized host with OAuth."
  );
  process.exit(2);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
