# M13.2.14A.4.1 — Production read-only diagnostic

Investigation aid only. **No Actor starts. No Sheet writes. No workflow execution.**

## Script

`backend/scripts/diagnose-linkedin-discovery-m13214a41.js`

Offline classifier/exclusion replay (local, no Apify):

`backend/scripts/offline-replay-qualification-exclusions-m13214a41.js`

## VPS commands

Replace `<opsai-host>` with the live deploy root (see `deploy.sh`: `gitsource` + `source`).

```bash
# Deployed commit
cd /var/www/<opsai-host>/gitsource && git rev-parse HEAD && git log -1 --oneline
cd /var/www/<opsai-host>/source/backend

# 1) Find Dec 14 runs near Sheet14 / Sheet15
LINKEDIN_DISCOVERY_DIAG=1 FIND_RUNS=1 node scripts/diagnose-linkedin-discovery-m13214a41.js

# 2) Inspect chosen OpsAi run (discovery config + item noise sample)
LINKEDIN_DISCOVERY_DIAG=1 WORKFLOW_RUN_ID=<uuid> node scripts/diagnose-linkedin-discovery-m13214a41.js

# 3) List scrapeforge Actor runs in export window (GET only)
LINKEDIN_DISCOVERY_DIAG=1 LIST_ACTOR_RUNS=1 \
  WINDOW_START=2026-12-14T05:00:00.000Z \
  WINDOW_END=2026-12-14T07:00:00.000Z \
  node scripts/diagnose-linkedin-discovery-m13214a41.js

# 4) One Actor run INPUT + dataset preview
LINKEDIN_DISCOVERY_DIAG=1 APIFY_RUN_ID=<id> node scripts/diagnose-linkedin-discovery-m13214a41.js

# 5) Scan window datasets for EMA / ESA / FSA / Pompano
LINKEDIN_DISCOVERY_DIAG=1 SCAN_NOISE=1 \
  WINDOW_START=2026-12-14T05:00:00.000Z \
  WINDOW_END=2026-12-14T07:00:00.000Z \
  node scripts/diagnose-linkedin-discovery-m13214a41.js
```

Sheet anchors:

- Sheet14 ≈ `2026-12-14T05:41:30.730Z` (≈65 rows)
- Sheet15 ≈ `2026-12-14T06:22:16.760Z` (≈52 rows)
- Failed enrichment run `8445e85a-94ba-4e08-9b93-caee5833183c` is **not** assumed to own both exports

## Evidence required before provider decision

1. OpsAi `workflow_run` id(s) with discovery counts ≈65 / ≈52 near those timestamps  
2. `executedConfig.selectedQueries` + planned `actorSearches`  
3. Apify `INPUT.search` / `postedLimit` / `sortBy` / `maxPosts` / build for each scrapeforge run in-window  
4. Dataset rows for EMA/ESA/FSA/Pompano tied to that `INPUT.search`  
5. Persisted `qualifiedLead` + `_relevance.classification` on disputed Sheet rows (verbatim content)

Until (3)+(4) exist, provider phrase defect remains **hypothesis**, not **PASS**.
