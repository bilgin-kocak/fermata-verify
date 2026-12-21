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
