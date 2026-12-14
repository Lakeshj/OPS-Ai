# M13.2.14A.3 — Manual LinkedIn vs OpsAi comparison procedure

Use this when authenticated LinkedIn search finds posts that OpsAi did not return. Do not treat Apify public search as a guarantee of LinkedIn UI parity.

## Inputs to capture

1. Exact keyword string searched in LinkedIn.
2. Publication window (e.g. Past 24 hours).
3. Sort (Most recent / Relevant) if LinkedIn UI exposes it.
4. Manually identified post URLs (3–10).
5. OpsAi node saved config: strategy, qualification, geo, intent, Max Actor Requests, Max Leads.
6. OpsAi run output / executedConfig + providerMeta (queries executed, stopReason, coverage).
7. Apify dataset IDs / run IDs from the same discovery (read-only inspect only).

## Classification for each manual post URL

| Outcome | Meaning |
|---------|---------|
| Retrieved + rejected | Present in raw/provider items but dropped by qualification, exclude keywords, market exclude, or sales Filter |
| Retrieved + duplicate | Present then removed by post/company dedupe |
| Never retrieved by Apify | Absent from Actor dataset for the executed searches |
| Keyword not searched | Phrase never appeared in executed Actor batches (Actor cap / incomplete coverage) |
| Query modified | OpsAi searched a rewritten/geo-suffixed/buyer-variant string instead of the configured keyword |

## Distinguishing causes

- **Provider limitation:** same exact public search string + window still missing in Apify dataset → not an OpsAi filter bug.
- **Internal processing:** present in dataset / rawPosts but absent from node output → inspect qualification mode, exclusions, dedupe, Filter.
- **Coverage gap:** keyword listed in `unsearchedKeywords` / incomplete coverage under Max Actor Requests → raise Actor cap or reduce phrase count; do not raise provider spend budgets blindly.

## Safety

No new billable Actor starts required for this procedure when datasets and run diagnostics already exist.
