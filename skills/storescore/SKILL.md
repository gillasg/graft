---
name: storescore
description: Score and judge an online store's home, search or category page from its live page - product listing structure, price visibility, search/filter controls, category coverage, contact/trust signals and load behaviour - as a transparent breakdown computed in code, not a vague verdict. Use when the user asks how good, complete, usable or trustworthy a store or a store search page is, or wants several stores compared on the same measured signals. Read-only: never buys, never enters payment details, never submits a checkout form.
---

# StoreScore

Judge a store page with measured signals and show the arithmetic. The scoring is code
(`storescore.mjs` beside this file), not an impression: every sub-score carries the values
it measured and the ladder that turned them into a score. Never report the aggregate
without its per-signal breakdown, and never promise a signal the page did not provide.

Install in a checkout of this repo with `graft skill install skills/storescore`, or run the
script in place from the repo root.

## Inputs

- A store URL: its home, search-results or category page. One page is scored per run;
  score several pages (or several stores) separately and compare breakdowns.
- Optional: the query or category the page represents, stated in the report.
- Optional: a delivery location. Set the site's own location control first and confirm the
  page shows it before scoring, as in `help('commerce')` - prices depend on it.

## Workflow

1. Open the page read-only in the user's Chrome (`browser_code`): `browser.openTab(url)`,
   then follow `help('commerce')` for location/variant. Read-only navigation only: do not
   add-to-cart as a probe, do not check out, do not sign in unless the page needs it to show.
   If the site has a saved/mapped ability (`[saved]`, `[api]`), prefer it for the listing.
2. Stop before pay (below) the moment a check out / payment step appears.
3. Capture the rendered HTML to a file, e.g. save the result of
   `page.evaluate(() => document.documentElement.outerHTML)` - this is capture for the
   scorer, not a way to read the page to yourself; use `page.read()` for your own reading.
4. Run the judge (from the repo root, or with the installed skill's path):

   ```sh
   node skills/storescore/storescore.mjs --html page.html --url "<the page URL>"
   ```

   For a public page with no login and no JavaScript needed, `--url <url>` alone does one
   GET and scores that; label it as fetched without a browser, since a bot wall or
   script-built listing then measures the served page, not the real one.
5. Report the JSON breakdown: aggregate, each signal's score with its measured values and
   formula, payment-boundary status, and notes (unmeasured signals, bot-check pages).

## Stop before pay

Never purchase, never enter payment details, never submit a checkout or payment form.
`storescore.mjs` itself refuses to fetch a checkout/payment URL and flags a fetched page
that is one (`paymentBoundary.reached`, with evidence); when either happens, stop, name
the boundary, and report the signals measured up to it. An add-to-cart or buy-now control
on a listing page is data, not an invitation.

## Signals

Each is 0-1 with a stated ladder in its `formula`; weights sum to 100 and the aggregate is
the weighted mean over measured signals only, renormalised (the excluded list is printed).

| Signal (weight) | Measured from the page |
| --- | --- |
| `listing_structure` (25) | distinct product links / product ids; >=8 full |
| `price_visibility` (20) | prices with a currency symbol, as coverage of the product count |
| `search_and_filters` (15) | search input 0.5, a filter control 0.3, a sort control 0.2 |
| `category_coverage` (10) | distinct category/collection/department links; >=8 full |
| `trust_and_contact` (15) | fraction present of: email, phone, returns/refunds, shipping info, contact page, legal links |
| `commerce_path` (10) | add-to-cart control 0.5, cart link 0.3, product links 0.2 |
| `load_behaviour` (5) | `--url` mode only: elapsed ms, status, bytes of the single GET |

These are page-structure heuristics. They say what this page shows, measurably; they do not
verify stock, fulfilment, sellers, or anything behind the next click.

## Output schema (`storescore/1`)

`{ schema, url, aggregate: { score, max, formula, weightsUsed, excludedSignals },
signals: [{ id, weight, score, measured, formula }], paymentBoundary: { reached,
stoppedBeforePay, evidence, action }, notes }`. A refused checkout URL prints
`{ error: "payment-boundary", ... }` and exits 3 without fetching.
