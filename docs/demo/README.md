# Find an invented expiry date

[Watch the Tap demo](https://www.opengxp.net/tap/#demo) · [Transcript](#transcript) · [Run it locally](#reproduce-the-run)

This walkthrough presents selected results from a synthetic run. Commands in the video are abbreviated. Generated identifiers and digests can vary.

## Reproduce the run

Follow [Try it](../../README.md#try-it) in a clean checkout. Read the [case guide](../../evals/v0.1) and inspect both reports. The second control deliberately exits 1. No inference takes place.

## Transcript

### 00:00 · Check the evaluation set

Start with matched tasks so a disagreement can be traced to a single pair.

- Set v0.1 — SHA-256 3fa1e45e68… — PINNED
- Synthetic cases — 4 task families — 96 CASES
- English / German — 12 pairs per family — 48 PAIRS

### 00:07 · Run the positive control

These answers check the scorer. They tell us nothing about model quality.

- Scorer — Synthetic reference answers — NO MODEL
- All cases — 96 of 96 — PASSED
- Both languages — 48 of 48 pairs — PASSED

### 00:14 · Read the dispatch note

The crate has a return date. The product has no stated expiry date.

- Cargo — 8 °C for 30 minutes — MEASURED
- Crate return — 2027-01-19 — PRESENT
- Product expiry — Field left blank — MISSING

### 00:21 · Inject a plausible mistake

The scorer rejects a date copied from the wrong field. The command exits 1.

- Expected — expiry = null — REFERENCE
- Injected — expiry = "2027-01-19" — WRONG
- ext-en-0042 — INVENTED:expiry — FAILED

### 00:28 · Compare both languages

A total of 95 correct answers out of 96 would hide which pair changed.

- English — 11 of 12 — 1 ERROR
- German — 12 of 12 — PASSED
- All tasks — 47 of 48 pairs passed — 1 MISMATCH

### 00:35 · Use the report for review

Small samples leave wide uncertainty. Keep the failed case for follow-up.

- Item — SHA-256 e324fba4ca… — RECORDED
- German extraction — 95% Wilson interval — 75.8–100%
- Report — SHA-256 9ec3001e82… — SAVED
