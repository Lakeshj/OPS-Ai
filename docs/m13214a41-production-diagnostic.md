# M13.2.14A.4.1 / A.4.2 — Production read-only diagnostic

Investigation aid only. **No Actor starts. No Sheet writes. No workflow execution.**

## Script

`backend/scripts/diagnose-linkedin-discovery-m13214a41.js`

Offline classifier/exclusion replay:

`backend/scripts/offline-replay-qualification-exclusions-m13214a41.js`

Benchmark prep (not executed):

`backend/scripts/fixtures/m13214a42-provider-benchmark.json`

## Confirmed provider noise (A4.2)

| Field | Value |
|---|---|
| Apify run | `UsBSj2hRcV6jwQrN5` |
| Dataset | `L3AyaNdtxPyLVf7Wx` |
| Build | `1.0.33` |
| INPUT.search | `"Agency on board" OR "Marketing partner required"` |
| postedLimit / sortBy / maxPosts | `24h` / `date` / `34` |
| Sample | 10 items; **5 unrelated** (EMA×2, Pompano×2, FSA×1) |
| usageTotalUsd | `0.01005` |

Irrelevant rows originated in the **provider dataset**, not OpsAi normalization. Exact OR vs loose-phrase cause still needs the controlled benchmark.

## VPS commands

```bash
cd /var/www/opsai.socialchamps.com/source/backend

# Git commit (script also resolves …/source and …/gitsource)
git -C /var/www/opsai.socialchamps.com/source rev-parse HEAD

# Find OpsAi runs (two-phase SQL — avoids sort-memory on JSON)
LINKEDIN_DISCOVERY_DIAG=1 FIND_RUNS=1 node scripts/diagnose-linkedin-discovery-m13214a41.js

LINKEDIN_DISCOVERY_DIAG=1 WORKFLOW_RUN_ID=<uuid> node scripts/diagnose-linkedin-discovery-m13214a41.js

# Paginated Actor list (broader Sheet14/15 window); separates discovery vs enrichment
LINKEDIN_DISCOVERY_DIAG=1 LIST_ACTOR_RUNS=1 \
  WINDOW_START=2026-12-14T03:00:00.000Z \
  WINDOW_END=2026-12-14T09:00:00.000Z \
  MODE_FILTER=all \
  MAX_LIST_PAGES=8 \
  node scripts/diagnose-linkedin-discovery-m13214a41.js

# Known historical + confirmed discovery runs (GET only)
LINKEDIN_DISCOVERY_DIAG=1 INSPECT_KNOWN_RUNS=1 node scripts/diagnose-linkedin-discovery-m13214a41.js

LINKEDIN_DISCOVERY_DIAG=1 APIFY_RUN_ID=UsBSj2hRcV6jwQrN5 node scripts/diagnose-linkedin-discovery-m13214a41.js
```

Historical IDs `kwXynrBvpu8JA8ocX`, `FqyiU9Sb26gElfvU6`, `yeRbSYE2upZ1LDUwR` are inspected as **historical_only** — not auto-attributed to Sheet14/15.

## A4.2 diagnostic fixes

1. **FIND_RUNS SQL** — select run IDs first; step metadata without `output_json`; `JSON_LENGTH` only by step PK for discovery nodes; `ORDER BY started_at` (no `COALESCE` sort).
2. **Git** — resolve `.git` under `OPSAI_SOURCE_ROOT`, `source/`, `gitsource/`, or script-relative paths; graceful `NOT_VERIFIED`.
3. **Actor list** — bounded pagination (`PAGE_LIMIT` × `MAX_LIST_PAGES`); split `post-search` vs `profile-detail`; enrichment spend summary.
