# M13.2.14A.3.1 — Recovery notes for run `8445e85a-94ba-4e08-9b93-caee5833183c`

Read-only recovery guidance. Do **not** start new billable Actors or re-run Sheets writes automatically.

## What failed

Enrichment node `dataEnrichment-1796709025164` finished processing (65 in / 25 processed / 11 enriched) at `2026-12-14T05:01:36.717Z`, then MySQL rejected `workflow_run_steps.output_json` (`Invalid JSON text: The surrogate pair in string is invalid`). The run was marked failed while the enrichment step could remain `running`, so the editor kept showing Running.

## Recover without re-billing

1. **Upstream discovery step** for `linkedinLeadDiscovery-1796708833805` — if `output_json` persisted, reuse those 65 items as the source of truth for “all discovered records”.
2. **Apify datasets (read-only inspect)**  
   - Profile run `GAjhdnxC4WLdOZoo7` / dataset `dSM5lIPghQmiJC7sa`  
   - Company run `ZbaOpFK5pjiZeDja4` / dataset `4emV3jFF2ZGn7XMOu`  
   List sibling runs around the same timestamp if batches spanned more than these two.
3. **Enrichment durable cache** (`workflow_enrichment_cache`) for the workspace — cache hits were already 11; identities may still be reconstructible.
4. After deploying the JSON-safe persist fix, a **manual controlled re-persist / re-execute Enrichment only** (with Actor reuse + cache) may rewrite the step without new paid discovery. Prefer reuse/cache; do not full-workflow re-run by default.

## Preserve 65 downstream

Enrichment Max Leads 25 must not drop the other 40 from the item stream. Confirm output item count remains 65 with accurate enrichment status (`enriched` / `unmatched` / not processed). Do not raise enrichment limits or budgets for recovery.
