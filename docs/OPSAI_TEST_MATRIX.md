# OpsAi test matrix (scheduling, not reduction)

Do **not** delete tests. Do **not** skip security, migrations, typecheck, or relevant regressions. Do **not** run the full workflow suite after every tiny edit.

Level 3 = `cd backend && npm run test:workflows` (registers GSC/GA4/Ads/Meta/Gmail/engine smokes). Frontend typecheck: `cd frontend && npx tsc --noEmit`. Inspector: `cd frontend && npx tsx scripts/smoke-inspector-view.ts`.

## LEVEL 1 — Targeted (during implementation)

Changed layer only.

| Area | Command |
|------|---------|
| One backend smoke | `cd backend && node scripts/smoke-workflow-<name>.js` |
| LinkedIn Lead M10.3.11 buyer relevance (offline) | `cd backend && node scripts/smoke-workflow-linkedin-lead-m10311.js` (fixture; no live Apify) |
| LinkedIn Lead M10.3.12 human-readable Copy Results | `cd frontend && npx tsx scripts/smoke-linkedin-lead-m10312.ts` (offline; no Apify) |
| Google Sheets M10.3.13 OAuth + LinkedIn write path | `cd backend && node scripts/smoke-workflow-google-sheets-m10313.js` (offline; no live Google/Apify) |
| Google OAuth M10.3.14 shared repair | `cd backend && node scripts/smoke-workflow-google-oauth-m10314.js` |
| LinkedIn include/exclude M10.3.14 | `cd backend && node scripts/smoke-workflow-linkedin-lead-m10314.js` |
| Google Sheets M10.3.16 automatic headers | `cd backend && node scripts/smoke-workflow-google-sheets-m10316.js` |
| Google Sheets M10.3.18 custom headers & mapping | `cd backend && node scripts/smoke-workflow-google-sheets-m10318.js`; `cd frontend && npx tsx scripts/smoke-google-sheets-m10318.ts` |
| Sheets/LinkedIn M10.3.19 field selector + LinkedIn schema | `cd backend && node scripts/smoke-workflow-linkedin-lead-m10319.js`; `cd frontend && npx tsx scripts/smoke-google-sheets-m10319.ts` |
| LinkedIn Lead M10.3.20 completeness + extraction quality | `cd backend && node scripts/smoke-workflow-linkedin-lead-m10320.js` (offline fixtures; no live Apify) |
| Data Enrichment M13.1 Native | `cd backend && node scripts/smoke-workflow-data-enrichment-m131.js` (offline fixtures; no live Apollo/Hunter/Apify) |
| Data Enrichment M13.2 Apify/Hunter | `cd backend && node scripts/smoke-workflow-data-enrichment-m132.js` (offline fixtures; no live Apify/Hunter charges) |
| Data Enrichment M13.2.1 retention/turnover/live-ready | `cd backend && node scripts/smoke-workflow-data-enrichment-m1321.js` (offline). Live connectivity: `node scripts/diagnose-data-enrichment-m1321-live.js`. Billable one-lead: `ENRICHMENT_LIVE_APPROVED=1 node scripts/diagnose-data-enrichment-m1321-live.js --enrich=<native\|apify-profile\|apify-company\|apollo\|hunter-find\|hunter-verify>` |
| Data Enrichment M13.2.2 zero-output / inheritance / UI | `cd backend && node scripts/smoke-workflow-data-enrichment-m1322.js` (offline; no Apify charges) |
| Enrichment → Sheets M13.2.3 | `cd backend && node scripts/smoke-workflow-data-enrichment-m1323.js` (mocked Sheets; no live Google/Apify) |
| Enrichment perf M13.2.3 | `cd backend && node scripts/smoke-workflow-data-enrichment-m1323-perf.js` (mocked Apify Actor starts; no charges) |
| Execution poll M13.2.3 | `cd frontend && npx tsx scripts/smoke-execution-poll-m1323.ts` |
| Sheets/Enrichment M13.2.4 | `cd backend && node scripts/smoke-workflow-google-sheets-m1324.js`; `cd frontend && npx tsx scripts/smoke-data-enrichment-presentation-m1324.ts` |
| Sheets/Excel M13.2.4A | `cd backend && node scripts/smoke-workflow-google-sheets-m1324.js`; `cd backend && node scripts/smoke-workflow-google-sheets-m10316.js`; `cd backend && node scripts/smoke-xlsx-builder-header-m1324a.js` (offline). Live enrich/Sheets/LinkedIn timing remain manual until credentials + deploy. |
| Preflight/retry M13.2.4B | `cd backend && node scripts/smoke-workflow-preflight-m1324b.js` (offline). |
| Sheets alignment M13.2.5 | `cd backend && node scripts/smoke-workflow-google-sheets-m1325.js` (offline prod-shaped gap/shift/dup fixtures). |
| Sheets grid capacity M13.2.5B | `cd backend && node scripts/smoke-workflow-google-sheets-m1325b.js` (offline; AppendDimension before explicit PUT; prod 1176→1188 case). |
| Sheets date format + enrichment match M13.2.6 | `cd backend && node scripts/smoke-workflow-google-sheets-m1326.js` (offline). |
| Company identity / Copy / buyer M13.2.7 | `cd backend && node scripts/smoke-workflow-data-enrichment-m1327.js`; `cd backend && node scripts/smoke-workflow-linkedin-lead-m10311.js`; `cd frontend && npx tsx scripts/smoke-data-enrichment-copy-m1327.ts`; `cd frontend && npx tsx scripts/smoke-data-enrichment-presentation-m1324.ts` (offline; no Actor). Cache audit (read-only): `WORKSPACE_ID=… node scripts/diagnose-enrichment-cache-m1327.js`. Sheets reconcile (read-only): `node scripts/diagnose-sheets-enrichment-reconcile-m1327.js`. |
| Strict phrases / lead registry M13.2.8 | `cd backend && node scripts/smoke-workflow-linkedin-lead-m1328.js`; also M13.2.7 + M10.3.11 + M13.2.6 Sheets date smokes. Migration: `040_workflow_lead_records.sql` via `npm run db:migrate`. |
| Multi-keywords / lead limit modes M13.2.8A | `cd backend && node scripts/smoke-workflow-linkedin-lead-m1328a.js`; `cd frontend && npx tsx scripts/smoke-parse-multi-keywords-m1328a.ts`; also M13.2.8 + M13.2.7 smokes. |
| Field mapping / dates / 524 / output sync M13.2.9 | `cd backend && node scripts/smoke-workflow-m1329.js`; `cd backend && node scripts/smoke-workflow-linkedin-lead-m1328.js`; `cd backend && node scripts/smoke-workflow-google-sheets-m1326.js`; `cd frontend && npx tsx scripts/smoke-occurrence-dirty-m1329.ts`; `cd frontend && npx tsc --noEmit`. Migration `040_workflow_lead_records.sql`. No billable Actors; no production sheet writes. |
| Undo + Fetch Existing Headers M13.2.10 | `cd backend && node scripts/smoke-workflow-m1310.js`; `cd frontend && npx tsx scripts/smoke-workflow-undo-headers-m1310.ts`; also M13.2.9 smokes + `cd frontend && npx tsc --noEmit`. No live Sheets writes / Actors. |
| Lead quality observation M13.2.11 | `cd backend && node scripts/smoke-workflow-linkedin-lead-m13211.js`; also M10.3.11 + M13.2.7 + M13.2.8/8A + M13.2.9/10 smokes; `cd frontend && npx tsc --noEmit`. Observation mode only — no new exclusions activated. No Actors. |
| Native extraction M13.2.12 | `cd backend && node scripts/smoke-workflow-linkedin-lead-m13212.js`; also M13.2.11 + M13.2.7–10 + data-enrichment smokes; `cd frontend && npx tsc --noEmit`. No Actors / sheet writes. |
| Buyer Priority + geo M13.2.14 | `cd backend && node scripts/smoke-workflow-linkedin-lead-m13214.js`; also M10.3.11 + M13.2.7–12 smokes; `cd frontend && npx tsc --noEmit`. No billable Actors. Buyer Priority / India-first default OFF for saved workflows. |
| Lead Discovery stabilization M13.2.14A | `cd backend && node scripts/smoke-workflow-linkedin-lead-m13214a.js`; `cd backend && node scripts/smoke-workflow-linkedin-lead-m13214.js`; `cd frontend && npx tsx scripts/smoke-workflow-duplicate-node-m13214a.ts`; also M13.2.9 (`sheetDisplaySerial` recommended mapping); `cd frontend && npx tsc --noEmit`. Migration `041_workflow_sheet_sequences.sql` via `npm run db:migrate`. No billable Actors / sheet writes / paid AI. |
| Cost control / enrichment soft-fail M13.2.14A.1 | `cd backend && node scripts/smoke-workflow-linkedin-lead-m13214a1.js`; `cd backend && node scripts/smoke-workflow-linkedin-lead-m13214a.js`; `cd frontend && npx tsx scripts/smoke-execution-status-m13214a1.ts`; `cd frontend && npx tsc --noEmit`. Migration `042_workflow_provider_search_inflight.sql` via `npm run db:migrate` (cross-process search coalesce). Sales eligibility Filter config: `docs/m13214a1-sales-eligibility-config.md`. No billable Actors. |
| Discovery regression / geo+recruitment spend M13.2.14A.2 | `cd backend && node scripts/smoke-workflow-linkedin-lead-m13214a2.js`; also M13.2.14 / M13.2.14A / M13.2.14A.1 + M10.3.11 buyer smokes; `cd frontend && npx tsc --noEmit` if FE touched. No billable Actors. India geo must stay outside quoted phrases; employment hiring ≠ agency buyer. |
| Simplify discovery / Direct + All posts M13.2.14A.3 | `cd backend && node scripts/smoke-workflow-linkedin-lead-m13214a3.js`; also M13.2.14 / 14A / 14A.1 / 14A.2 + M10.3.11; `cd frontend && npx tsc --noEmit`; comparison procedure `docs/m13214a3-manual-linkedin-comparison.md`. No billable Actors. Max Leads hard cap 25000 (not silent reset to 100). Saved workflows unchanged unless user selects new defaults. |
| MySQL JSON surrogate / stuck Running M13.2.14A.3.1 | `cd backend && node scripts/smoke-workflow-mysql-json-safe-m13214a31.js`; also M13.2.14A.3 family; `cd frontend && npx tsc --noEmit`. Recovery notes: `docs/m13214a31-recovery-run-8445e85a.md`. No billable Actors / no discovery strategy changes. |
| Apify dataset inspect M13.2.5A/M13.2.6 | Read-only: `APIFY_DATASET_INSPECT=1 APIFY_RUN_ID=<enrichmentActorRunId> node scripts/diagnose-apify-enrichment-dataset-m1325a.js` (no Actor start). Also `WORKFLOW_RUN_ID=…` or `LIST_RECENT_ENRICHMENT_RUNS=1` on prod host. |
| Schedule Trigger M10.3.17 date/time UX | `cd backend && node scripts/smoke-workflow-schedule-m10317.js`; `cd frontend && npx tsx scripts/smoke-schedule-m10317.ts` |
| GSC MCP plugin | `cd plugins/gsc-mcp && npm test` (or `cd backend && npm run test:gsc-mcp`) |
| GA4 MCP plugin | `cd backend && npm run test:ga4-mcp` |
| Google Ads MCP plugin | `cd plugins/google-ads-mcp && npm test` |
| Meta Ads MCP plugin | `cd plugins/meta-ads-mcp && npm test` |
| Instagram MCP plugin | `cd plugins/instagram-mcp && npm test` |
| Inspector / Table sort | `cd frontend && npx tsx scripts/smoke-inspector-view.ts` |
| Frontend types (UI/TS change) | `cd frontend && npx tsc --noEmit` |
| Schema | add migration; `cd backend && npm run db:migrate` |

## LEVEL 2 — Feature regression (after the fix)

Run the **affected family**, not everything.

| Change | Also run |
|--------|----------|
| GSC native / sort | `smoke-workflow-gsc-sort.js`, 14D.5 GSC parts in engine or `smoke-workflow-14d5.js` if it self-runs; `npm run test:gsc-mcp` |
| GSC MCP | `test:gsc-mcp` + GSC-SORT if analytics order |
| GA4 native/MCP | `test:ga4-mcp`; `smoke-workflow-ga4-ai-grounding.js` if grounding |
| Google Ads | `smoke-workflow-google-ads-v1.js`, `smoke-workflow-google-ads-mcp.js`, `plugins/google-ads-mcp` smoke |
| Meta Ads | `smoke-workflow-meta-ads-m2.js` … `m6.js`; M8.18 Native: `node scripts/smoke-workflow-meta-ads-m818.js`; M8.18.1 presentation: `cd frontend && npx tsx scripts/smoke-meta-ads-m8181.ts`; M8.18.2 data-path: `node scripts/smoke-workflow-meta-ads-m8182.js` (+ optional live `node scripts/diagnose-meta-ads-m8182.js`); `plugins/meta-ads-mcp` smoke |
| Instagram | M2: `node scripts/smoke-workflow-instagram-m2.js`; M2.1: `node scripts/smoke-workflow-instagram-m21.js`; M3: `node scripts/smoke-workflow-instagram-m3.js`; M4: `node scripts/smoke-workflow-instagram-m4.js`; M5: `node scripts/smoke-workflow-instagram-m5.js`; M6: `node scripts/smoke-workflow-instagram-m6.js`; M7: `node scripts/smoke-workflow-instagram-m7.js` + `plugins/instagram-mcp` smoke; M7.1 UX: `node scripts/smoke-workflow-instagram-m71.js` |
| Inspector display | inspector smoke + `tsc --noEmit` |
| Expressions / items / `$first` | engine file that owns the smoke; do not skip if item order changed |
| AI Agent | `node scripts/smoke-workflow-ai-12b.js`; M8.15 reliability: `node scripts/smoke-workflow-ai-m815.js`; M8.15.1 usage logging: `node scripts/smoke-workflow-ai-m8151.js`; M8.15.2 grounding: `node scripts/smoke-workflow-ai-m8152.js`; M8.15.3 Run Step graph tools: `node scripts/smoke-workflow-ai-m8153.js`; dataset Ads: `node scripts/smoke-workflow-ai-dataset-ads.js`; AI scope: `node scripts/smoke-workflow-ai-scope.js`; live AI scope: `node scripts/smoke-workflow-ai-live-scope.js` |
| Workflow Copilot context | M8.16 bridge: `node scripts/smoke-workflow-copilot-m816.js`; M8.16.1 local mock MCP + Copilot: `node scripts/smoke-workflow-ai-m8161.js`, `node scripts/smoke-workflow-copilot-m8161.js`; M8.16.2 Instagram MCP structural (no Meta): `node scripts/smoke-workflow-instagram-m8162.js` (+ affected 14B/14D smokes if plan path changed) |
| Instagram / Meta Ads isolation | M8.17: `node scripts/smoke-workflow-isolation-m817.js` (do not touch GSC/GA4/AI/Copilot implementations) |
| Facebook Page Native | M9.1: `node scripts/smoke-workflow-facebook-page-m91.js`; M9.1.1: `node scripts/smoke-workflow-facebook-page-m911.js` |
| LinkedIn Lead Discovery Native | M10.1: `node scripts/smoke-workflow-linkedin-lead-m101.js`; M10.2: `node scripts/smoke-workflow-linkedin-lead-m102.js`; M10.3 Apify: `node scripts/smoke-workflow-linkedin-lead-m103.js`; M10.3.1 credential/native UI: `node scripts/smoke-workflow-linkedin-lead-m1031.js`; M10.3.3 feed DNS: `node scripts/smoke-workflow-linkedin-lead-m1033.js`; M10.3.4 Perigon: `node scripts/smoke-workflow-linkedin-lead-m1034.js`; M10.3.5 credential ENUM/HTTP: `node scripts/smoke-workflow-linkedin-lead-m1035.js`; M10.3.6 session isolation: `node scripts/smoke-workflow-linkedin-lead-m1036.js`; M10.3.7 credential delete/duplicate: `node scripts/smoke-workflow-linkedin-lead-m1037.js`; M10.3.8 cross-type names: `node scripts/smoke-workflow-linkedin-lead-m1038.js`; M10.3.9 Apify actor input: `node scripts/smoke-workflow-linkedin-lead-m1039.js`; M10.3.11 buyer relevance: `node scripts/smoke-workflow-linkedin-lead-m10311.js`; M10.3.12 Copy Results: `cd frontend && npx tsx scripts/smoke-linkedin-lead-m10312.ts`; M10.3.13 Sheets OAuth/write: `node scripts/smoke-workflow-google-sheets-m10313.js`; M10.3.14 OAuth: `node scripts/smoke-workflow-google-oauth-m10314.js`; M10.3.14 keywords: `node scripts/smoke-workflow-linkedin-lead-m10314.js`; M10.3.19 schema: `node scripts/smoke-workflow-linkedin-lead-m10319.js`; M10.3.20 completeness: `node scripts/smoke-workflow-linkedin-lead-m10320.js` |
| Workflow engine core | targeted `smoke-workflow-engine.js` **only if** you changed scheduler/occurrences/edges — else Level 3 at milestone |

If Copilot, connections, Wait, Loop, or credentials changed, include that family’s smoke.

## LEVEL 3 — Milestone (explicit request, Git checkpoint, or deploy)

1. `cd frontend && npx tsc --noEmit`
2. `cd backend && npm run test:workflows`
3. Provider extras not fully inside the engine file: `test:gsc-mcp`, `test:ga4-mcp`, plugin `npm test` as needed
4. Report **exact failing IDs**. Do not hide new failures under 12B-7/8/28.

Known parked (unrelated unless you touched Agent prompts): `TEST 12B-7`, `TEST 12B-8`, `TEST 12B-28`.
