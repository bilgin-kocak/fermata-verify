# Progress

One short entry per milestone.

## M0: Scaffold (2026-12-21)

- Checked the facts in section 3 of `BUILD_PROMPT.md` against the Arc and Circle docs, the published
  `@circle-fin/x402-batching@4.0.0` and `@x402/core@2.34.0` packages, and the reference repos. The
  20 differences, the facts confirmed unchanged and 3 open questions are in
  [PORTING_NOTES.md](PORTING_NOTES.md).
- Cloned harness-lab (`cf1c7da5`) and fermata-stellar (`c5d99a52`) read-only next to this repo, as
  references.
- Added the layout from section 4, a uv workspace (`bench/`, Python 3.12) and a pnpm workspace
  (`buyer/`, Node 22), `.env.example`, `.gitignore` (`.env`, `data/private/`, keys), the Apache-2.0
  LICENSE, a README with the "What's real vs planned" table, and doc stubs.
- `buyer/src`: the verified Arc network constants, exact USD↔USDC atomic-unit conversion, and the
  config loader: caps default to $0.10 per call and $60 per run, and mainnet is refused unless
  `FERMATA_ALLOW_MAINNET=yes`.
- Tests: 11 TypeScript (vitest), and 15 Python (pytest) that guard against committing secrets or
  private data. CI runs both on GitHub Actions with no secrets.
- No payments, no deployments, nothing published.

## M1: Discovery (2026-12-22)

- `pnpm -C buyer discover` runs the 14 Discovery searches on `eip155:5042` with `siwx=false`:
  category `FINANCIAL_ANALYSIS` and the 13 queries. It pages by offset at the API's maximum page size and
  merges results by method and URL. That gives 1,802 unique listings from 11 providers.
- Every listing gets a suggested class (`answer`, `data`, `search-only`) and suggested families,
  read from its own URL and description by keyword rules. 45 are relevant: 20 answer endpoints and
  25 data endpoints. These are suggestions for the shortlist, not decisions.
- Each relevant listing got one unpaid request to read its 402 requirements: 44 confirmed an Arc
  USDC option at the listed price. BlockRun's 402 asks more than its listing because the price
  depends on the model in the body. No key is loaded and nothing is signed. The listing's own
  method is used, with a body built from its input schema, at most 2 requests at a time per
  provider, with backoff on 429 and 5xx.
- `GatewayClient.supports()` was not enough for this (GET only, v2 only, Gateway only, and it needs
  a key). This and six other findings are rows 21 to 27 of [PORTING_NOTES.md](PORTING_NOTES.md).
  The one that matters most for M3 is row 22: some 402 headers pass Node's 16 KiB header limit.
- Outputs: `data/candidates.csv` (all listings), `data/candidates.md` (the relevant ones), and a
  gitignored snapshot under `data/private/discovery/` that `--from` rebuilds from without new
  requests.
- Tests: 52 TypeScript tests, all with mocked `fetch`, cover paging, merging, rail detection, v1
  and v2 402 parsing, probe bodies, per-provider concurrency, classification, CSV escaping and the
  snapshot round trip. Python hygiene tests: 18, now also checking that discovery snapshots stay
  ignored and the candidate files stay committable.
- **Checkpoint:** the suggested shortlist was approved in chat and written to
  `config/services.yaml`. It has 9 services:
  - 3 answer services: Perplexity and Airscale via Orthogonal, and Exa via AIsa.
  - 6 data services: Financial Datasets via Orthogonal for income statements, SEC filings, CPI,
    the Treasury yield curve and central-bank rates, plus SqueezeOS's FRED series.

  Every family has at least one data service. `mortgage_30y` has only SqueezeOS, which is also
  the only vanilla-rail service. `buyer/src/services.ts` validates the file, and a test checks
  each entry against `data/candidates.csv`.
- Probing took three passes while the probe was being fixed (46, 46 and 45 unpaid requests), plus
  5 unpaid requests by hand to diagnose failures. No payments, no deployments, nothing published.
