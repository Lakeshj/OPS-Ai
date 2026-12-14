# M13.2.14A.5 — Provider benchmark & profile enrichment investigation

Investigation + dry-run tooling only until separately approved.

## Production layout

| Path | Role |
|---|---|
| `/var/www/opsai.socialchamps.com/gitsource/ops-ai` | Git repository |
| `/var/www/opsai.socialchamps.com/source` | Active application (**not** a Git repo) |
| `/var/www/opsai.socialchamps.com/deploy.sh` | Full deploy |

Do **not** treat `source` as a Git working tree. For diagnostic/benchmark scripts, copy files into `source/backend` (or deploy fully when approved).

## Targeted file copy (no full deploy)

From a machine that has the updated repo (or after `git pull` in `gitsource/ops-ai`):

```bash
SRC=/var/www/opsai.socialchamps.com/gitsource/ops-ai
DST=/var/www/opsai.socialchamps.com/source

# After merging/pulling A5 files into gitsource:
cp -v "$SRC/backend/scripts/benchmark-linkedin-providers-m13214a5.js" \
      "$DST/backend/scripts/"
cp -v "$SRC/backend/scripts/diagnose-profile-enrichment-m13214a5.js" \
      "$DST/backend/scripts/"
cp -v "$SRC/backend/scripts/fixtures/m13214a42-provider-benchmark.json" \
      "$DST/backend/scripts/fixtures/"
cp -v "$SRC/backend/scripts/smoke-benchmark-linkedin-m13214a5.js" \
      "$DST/backend/scripts/" 2>/dev/null || true

# Optional: updated discovery diagnostic
cp -v "$SRC/backend/scripts/diagnose-linkedin-discovery-m13214a41.js" \
      "$DST/backend/scripts/"
```

If files only exist on the workstation, `scp` the same paths into `source/backend/scripts/`.

## Benchmark runner

`backend/scripts/benchmark-linkedin-providers-m13214a5.js`  
Config: `backend/scripts/fixtures/m13214a42-provider-benchmark.json`

### Dry-run (default — no Actors)

```bash
cd /var/www/opsai.socialchamps.com/source/backend
node scripts/benchmark-linkedin-providers-m13214a5.js
# or
node scripts/benchmark-linkedin-providers-m13214a5.js --dry-run
```

### Live (separate approval only)

```bash
cd /var/www/opsai.socialchamps.com/source/backend
BENCHMARK_LIVE_APPROVED=1 CONFIRM_SPEND_USD=3 \
  node scripts/benchmark-linkedin-providers-m13214a5.js --live
```

Optional recall: `REFERENCE_POST_URLS='https://www.linkedin.com/feed/update/…,…'`

Limits: **8** Actor starts, **15** posts/search, **USD $3** hard stop.  
Each start sets Apify query `maxTotalChargeUsd` + `maxItems` (input `maxPosts` alone is not a spend guarantee).

## Profile enrichment diagnostic (GET-only)

```bash
cd /var/www/opsai.socialchamps.com/source/backend
LINKEDIN_PROFILE_DIAG=1 LIST_PROFILE_RUNS=1 \
  WINDOW_START=2026-12-14T03:00:00.000Z \
  WINDOW_END=2026-12-14T09:00:00.000Z \
  node scripts/diagnose-profile-enrichment-m13214a5.js

LINKEDIN_PROFILE_DIAG=1 APIFY_RUN_ID=<profileRunId> \
  node scripts/diagnose-profile-enrichment-m13214a5.js
```

## Confirmed code finding (no behaviour change yet)

OpsAi `apifyBatch.js` sends `maxPosts: 1` with up to 10 `profileUrls`.  
Scrapeforge schema: `maxPosts` limits **profiles** in `profile-detail` mode.  
This likely explains one dataset item per multi-URL batch. Fix only after VPS GET confirmation + approval.

## Historical run note

`8445e85a-94ba-4e08-9b93-caee5833183c` failed on Unicode JSON persist (pre-A3.1).  
Do not treat as regression of the Unicode fix. Sheet14/15 may come from editor Copy Results / partial execution — confirm via FIND_RUNS item counts vs persisted full-run outputs.
