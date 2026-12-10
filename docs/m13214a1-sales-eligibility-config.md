# M13.2.14A.1 — Required sales eligibility routing (ten-category workflow)

Do **not** silently rewrite saved workflows. Apply this manually (or via an approved config change).

## Goal

Confirmed excluded business markets (`salesOutputEligible=false`) must not reach approved Google Sheets output. Unknown / unset markets stay available for review.

## Exact Filter configuration (per category branch)

Insert a **Filter** node between **Data Enrichment** and the approved **Google Sheets** write node on each of the ten category branches:

| Parameter | Value |
|-----------|--------|
| Field (`fieldName`) | `salesOutputEligible` |
| Operator | `is_not_false` |
| Value | _(leave empty — unary operator)_ |

Optional review branch: add a second Sheets / Result path that receives items where `salesOutputEligible` `is_false` (excluded-market review), without mixing into the approved sales sheet.

## Why this operator

- `is_not_false` keeps `true`, `undefined`, and `null` (unknown / conflicting markets for review).
- Only explicit `false` (confirmed excluded business market) is dropped from approved sales output.
- Do **not** use `truthy` alone — it would drop unknown markets.

## What not to change

- Do not hardcode LinkedIn or country filters inside the universal Google Sheets executor.
- Do not change Max Leads when only testing Actor caps — set **Max Actor Requests** (e.g. `4`) on discovery nodes instead.
- Leaving **Max Actor Requests** empty preserves the computed default (24 when Max leads is 100).
