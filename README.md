# Fermata Verify

An independent, paid-for scorecard of data services that AI agents buy on Circle's Agent
Marketplace and pay for on Arc. For each task (a company's revenue as first reported in its 10-K, a
CPI 12-month change, the 10-year Treasury yield on a given day, ...) it answers one question:
**which service gives a correct answer, and what does each correct answer cost?**

How it will work:

1. We write hidden questions whose answers come from the official source (SEC EDGAR, FRED, BLS).
2. We buy an answer to each question from every shortlisted service, with real USDC on Arc.
3. A deterministic checker scores every reply. No model grades anything.
4. We publish cost per correct answer for each service. Each result comes with the Arc payment
   record for every call, TLSNotary proofs for a random sample of calls committed in advance, and an
   anchor of the run on Arc.

> **Status: M8 publishing built and tested on a testnet sample; the paid run is next.** The 9 services picked at M1 are 8 since
> amendment 1, and 100 hidden questions with their keys are frozen in `data/freeze.json`. The
> buyer has paid mock sellers on Arc testnet and reconciled to the cent, and sampled calls to the
> mocks are proved with TLSNotary through a notary we run. Each real service has an adapter. An
> unpaid dry run on Arc mainnet quoted split A at $15.996 for 504 calls, and spending up to $20 on
> it and a pilot is approved. It runs where the prover reaches the sellers directly
> ([docs/RUNNING.md](docs/RUNNING.md)). The analysis that applies the recommendation rule has
> been tested on the testnet runs only. ScoreAnchor is deployed on Arc testnet, and a testnet run
> file is anchored there. The mainnet deploy and anchors are approved and come after the paid run. The provider reports,
> the publish step, the site, the API and the MCP server are built and tested on a sample from a
> testnet run against our own mock sellers. No real service has been paid, scored or proved yet,
> no results are published, and nothing is deployed. The table below is kept up to date as milestones land.

## What's real vs planned

| Piece | Status | Where |
|-------|--------|-------|
| Repo layout, uv and pnpm workspaces, CI | Real (M0) | this repo, `.github/workflows/ci.yml` |
| Section 3 facts checked against the Arc and Circle docs | Real (M0) | [`docs/PORTING_NOTES.md`](docs/PORTING_NOTES.md) |
| Arc network constants, USD↔USDC conversion, spending-cap config with a mainnet guard | Real (M0), tested | `buyer/src/` |
| Discovery of candidate services on Arc: catalog search, unpaid 402 probes, suggested classes | Real (M1), tested | `buyer/src/discover.ts`, [`data/candidates.md`](data/candidates.md), `data/candidates.csv` |
| Shortlist: 9 services (3 answer, 6 data) and the families each claims, picked by a person; 8 since amendment 1 dropped one data service before any paid call | Real (M1), validated; amended in M5 ([PROTOCOL.md](docs/PROTOCOL.md#amendments)) | [`config/services.yaml`](config/services.yaml) |
| 100 hidden questions and keys from SEC EDGAR and FRED, deterministic checker, protocol frozen before any paid call | Real (M2), tested | `bench/`, [`docs/PROTOCOL.md`](docs/PROTOCOL.md), [`data/freeze.json`](data/freeze.json) |
| Buyer with caps, ledger and settlement poller, tested on Arc testnet against mock sellers | Real (M3), tested offline and on Arc testnet | `buyer/`, `data/runs/testnet-m3-*` |
| TLSNotary proofs for a committed sample of paid calls, verified offline; notary public key published | Real (M4), tested on Arc testnet against HTTPS mock sellers; no real seller proved yet | `attest/`, `buyer/src/prover.ts`, [`data/notary.json`](data/notary.json), `data/runs/testnet-m4-*` |
| Adapters for the 8 shortlisted services, each scored only on the families it declares | Real (M5), tested against synthetic bodies in each provider's documented shape; no paid response seen yet | `buyer/src/adapters/`, `buyer/fixtures/adapters/` |
| Mainnet dry run: every service's real 402 quote, nothing signed | Real (M5): split A quoted at $16.296 for 516 calls ($15.996 for 504 after amendment 1) | `buyer/src/run.ts --dry-run`, [`data/dry-runs/`](data/dry-runs/) |
| First mainnet run: split A, 2 repetitions, sampled calls proved | Approved (up to $20 with a pilot); not run yet. It runs on a machine that reaches the sellers directly | `buyer/`, [`docs/RUNNING.md`](docs/RUNNING.md) |
| Analysis: per service and family, counts, accuracy with a bootstrap interval, cost per correct answer, latency, prices; the recommendation rule; the split-B plan and confirmation; charts | Real (M6), tested on synthetic runs and on the testnet runs against mock sellers; no real service scored yet | `bench/src/fermata_bench/analyze.py`, [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md), [sample](data/runs/testnet-m4-2/analysis/tables.md) |
| Split-B confirmation of each family's pick and runner-up | Planned: runs after split A, and its spend needs separate approval | `buyer/src/run.ts --plan` |
| ScoreAnchor contract: no owner, no upgrade path; tested with Arc Foundry | Real (M7) on Arc testnet, with a testnet run file anchored; mainnet deploy approved, not done yet (it follows the paid run) | `contracts/`, [`docs/ANCHOR.md`](docs/ANCHOR.md) |
| Run file and root: allow-listed public fields, RFC 8785 canonical form, root = its SHA-256 | Real (M7), tested in Python and TypeScript; built only from the testnet run so far | `bench/src/fermata_bench/runfile.py`, `buyer/src/anchor.ts`, [sample](data/runs/testnet-m4-2/run.json) |
| Private report to each provider before publishing: its numbers, its wrong answers with our keys and evidence hashes | Real (M8), tested on the testnet run; none sent yet, as there is no real run | `bench/src/fermata_bench/reports.py`, [`docs/DISPUTES.md`](docs/DISPUTES.md) |
| Publish step: the anchored run file split into public JSON, with an index of every file's hash | Real (M8), tested; only the testnet sample is published, to show the format | `bench/src/fermata_bench/publish.py`, [`data/sample/`](data/sample/), `data/published/` (empty) |
| Site, HTTP API and MCP server (stdio and streamable HTTP), read-only and free; one container image | Real (M8), tested on the sample; not deployed. Publishing real results and deploying each need approval | `site/`, `api/`, `Dockerfile` |
| Outside-agent example | Planned (M9) | `examples/outside-agent/` |

**We run the notary.** TLSNotary proofs are produced with a notary we operate. Its public key is
in [`data/notary.json`](data/notary.json). Independent notaries are planned, not in place.

## Layout

```
bench/                   Python 3.12 + uv: questions, keys, checker, analysis
buyer/                   TypeScript (Node 22): discovery, adapters, payments, ledger, runner
attest/                  Rust: trimmed fermata-attest (notary, prove, verify --offline)
contracts/               Solidity + Arc Foundry: ScoreAnchor
api/                     TypeScript: HTTP API and MCP server over published results
site/                    static scores site built from published JSON
examples/outside-agent/  what an outside user runs
config/                  services.yaml (the shortlist), protocol parameters
data/                    runs, ledger, published/ and sample/; data/private/ (bodies, keys,
                         presentations, provider reports) is gitignored
docs/                    protocol, methodology, limitations, disputes, demo, application facts,
                         porting notes, progress
```

## Development

Requirements: Python 3.12 with [uv](https://docs.astral.sh/uv/), Node 22.19+ with pnpm 10, and for
`attest/` Rust (the toolchain is pinned in `attest/rust-toolchain.toml`).

```bash
uv sync
```

```bash
uv run pytest
```

```bash
pnpm install
```

```bash
pnpm typecheck && pnpm test
```

Discovery reads the free Circle Discovery API and sends one unpaid request to each relevant
listing to read its 402 payment requirements. It loads no key and signs nothing.

```bash
pnpm -C buyer discover
```

The dry run reads every shortlisted service's real 402 quote on Arc mainnet for one split, with
one unpaid request per service, and prints per-service quotes and the total. It loads no key and
signs nothing.

```bash
pnpm -C buyer run run --dry-run --split A
```

The paid mainnet run, step by step, is in [docs/RUNNING.md](docs/RUNNING.md). A scored run is
analysed with:

```bash
uv run fermata-bench analyze --run data/runs/<run_id>
```

The site, the API and the MCP server read a publication. To try them on the sample:

```bash
pnpm -C site build -- --data ../data/sample
```

```bash
FERMATA_DATA=data/sample pnpm -C api start
```

Then open `http://localhost:8787`, or ask `http://localhost:8787/v1/recommend?family=fed_funds`.
[api/README.md](api/README.md) has the routes, the MCP tools and the container image.

Copy `.env.example` to `.env` for local settings. `.env` and `data/private/` are gitignored and
must never be committed. The buyer defaults to Arc testnet and refuses mainnet unless
`FERMATA_ALLOW_MAINNET=yes`.

## Limitations

See [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md). In short: structured numeric and date facts only;
each run is one day's snapshot; the intervals are wide at this sample size; we run the notary.

## Prior work

- The method was used once before, in the Annealab study "Cost per verified answer on AIsa":
  [harness-lab, `studies/2026-11-28-aisa-cost-per-verified-answer`](https://github.com/bilgin-kocak/harness-lab/tree/main/studies/2026-11-28-aisa-cost-per-verified-answer).
- Fermata on Stellar, whose attestor this project trims and reuses:
  [fermata-stellar](https://github.com/bilgin-kocak/fermata-stellar).

## License

[Apache-2.0](LICENSE). Code copied from harness-lab (MIT) keeps its original copyright notice.
