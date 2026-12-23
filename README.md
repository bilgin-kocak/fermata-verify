# Fermata Verify

An independent, paid-for scorecard of data services that AI agents buy on Circle's Agent
Marketplace and pay for on Arc. For each task (a company's revenue as first reported in its 10-K, a
CPI 12-month change, the 10-year Treasury yield on a given day, ...) it answers one question:
**which service gives a correct answer, and what does each correct answer cost?**

How it works:

1. We write hidden questions whose answers come from the official source (SEC EDGAR, FRED, BLS).
2. We buy an answer to each question from every shortlisted service, with real USDC on Arc.
3. A deterministic checker scores every reply. No model grades anything.
4. We publish cost per correct answer for each service. Each result comes with the Arc payment
   record for every call, TLSNotary proofs for a random sample of calls committed in advance, and an
   anchor of the run on Arc.
5. Any agent can then ask which service to use, over HTTP or MCP, and pay that service itself
   ([examples/outside-agent](examples/outside-agent/README.md)).

> **Status: built and tested end to end on Arc testnet. The paid run against the real services on
> Arc mainnet is the first grant milestone and has not been run.** The 8 shortlisted services were
> picked from Circle's discovery API, and 100 hidden questions with their keys are frozen in
> `data/freeze.json`. On Arc testnet, `scripts/demo-testnet.sh` runs the whole flow in one command
> against our own HTTPS test sellers: Gateway nanopayments, TLSNotary proofs of a committed sample
> through a notary we run, every payment followed to its Arc settlement, the ledger reconciled with
> the Gateway balance to the cent, scoring, and the run file anchored on Arc. Each real service has
> an adapter, and an unpaid dry run on Arc mainnet quoted split A at $15.996 for 504 calls. The
> analysis, provider reports, publish step, site, API, MCP server and outside-agent example are
> built and tested on a testnet sample. No real service has been paid, scored or proved yet, no
> results are published, and nothing is deployed. The table below is kept up to date.

## What's live

Nothing public yet. Once the paid run is published and deployed (each needs approval), this
section gives the addresses of the site, the API (`/v1`) and the MCP server (`/mcp`), the
ScoreAnchor contract on Arc mainnet, and each run's anchor transaction.

On Arc testnet today: ScoreAnchor at
[`0xFd82924Cb8652e2F58f4f3E9e3C6673800882990`](https://explorer.testnet.arc.io/address/0xFd82924Cb8652e2F58f4f3E9e3C6673800882990),
and the testnet run `testnet-m4-2` (against our mock sellers) anchored in
[`0x97f8bd5f…20fbb`](https://explorer.testnet.arc.io/tx/0x97f8bd5f86782ec10eee29faf25853f19f7a11ebdb95320cb1f90d2645d20fbb).
Its publication, [`data/sample/`](data/sample/), is what the site, API and MCP server serve when
run locally. The demo run `testnet-demo-cloud-1` (2026-12-23, 30 Gateway payments to our test
sellers) settled in
[`0xb4275646…80684`](https://explorer.testnet.arc.io/tx/0xb4275646fe811ff64c5383a6bbbcc6ef703de55b26fbdcc25843fb030ac80684)
and is anchored in
[`0xdfa4c51d…b44c0`](https://explorer.testnet.arc.io/tx/0xdfa4c51d0eb9399f02370ef73bc53fd1619f7d6a37285b737517416bdb3b44c0).

## Use it from your agent

[`examples/outside-agent/README.md`](examples/outside-agent/README.md) is written for someone
outside the project: install the Circle CLI and fund your own Agent Wallet on Arc, add the
Fermata Verify MCP server to Claude Code or Claude Desktop, let the agent call
`recommend_service`, then pay that service with `circle services pay ... --max-amount <price>`.
[`pay-recommended.mjs`](examples/outside-agent/pay-recommended.mjs) does the same without an LLM,
and pays nothing unless given `--pay`.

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
| One-command demo on Arc testnet: Gateway payments, proofs, settlement, reconciliation, scoring, anchor | Real, run on Arc testnet (`testnet-demo-cloud-1`: 30 payments in one settlement, 8 calls proved and 2 unprovable, reconciled to the cent, anchored) | [`scripts/demo-testnet.sh`](scripts/demo-testnet.sh), [`docs/RUN_WITH_CLAUDE.md`](docs/RUN_WITH_CLAUDE.md), `data/runs/testnet-demo-cloud-1` |
| First mainnet run: split A, 2 repetitions, sampled calls proved | Planned: the first grant milestone; not run. It runs on a machine that reaches the sellers directly | `buyer/`, [`docs/RUNNING.md`](docs/RUNNING.md) |
| Analysis: per service and family, counts, accuracy with a bootstrap interval, cost per correct answer, latency, prices; the recommendation rule; the split-B plan and confirmation; charts | Real (M6), tested on synthetic runs and on the testnet runs against mock sellers; no real service scored yet | `bench/src/fermata_bench/analyze.py`, [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md), [sample](data/runs/testnet-m4-2/analysis/tables.md) |
| Split-B confirmation of each family's pick and runner-up | Planned: runs after split A, and its spend needs separate approval | `buyer/src/run.ts --plan` |
| ScoreAnchor contract: no owner, no upgrade path; tested with Arc Foundry | Real (M7) on Arc testnet, with testnet run files anchored; the mainnet deploy comes with the first milestone | `contracts/`, [`docs/ANCHOR.md`](docs/ANCHOR.md) |
| Run file and root: allow-listed public fields, RFC 8785 canonical form, root = its SHA-256 | Real (M7), tested in Python and TypeScript; built only from the testnet run so far | `bench/src/fermata_bench/runfile.py`, `buyer/src/anchor.ts`, [sample](data/runs/testnet-m4-2/run.json) |
| Private report to each provider before publishing: its numbers, its wrong answers with our keys and evidence hashes | Real (M8), tested on the testnet run; none sent yet, as there is no real run | `bench/src/fermata_bench/reports.py`, [`docs/DISPUTES.md`](docs/DISPUTES.md) |
| Publish step: the anchored run file split into public JSON, with an index of every file's hash | Real (M8), tested; only the testnet sample is published, to show the format | `bench/src/fermata_bench/publish.py`, [`data/sample/`](data/sample/), `data/published/` (empty) |
| Site, HTTP API and MCP server (stdio and streamable HTTP), read-only and free; one container image | Real (M8), tested on the sample; not deployed. Publishing real results and deploying each need approval | `site/`, `api/`, `Dockerfile` |
| Outside-agent example: README for someone outside the project, and a script that asks for the recommendation and pays it with the Circle CLI | Real (M9), tested against the sample with a stand-in for the Circle CLI; not run end to end on mainnet yet (it needs a published run and a deployed server) | [`examples/outside-agent/`](examples/outside-agent/) |
| Stranger test: someone outside the project follows that README on mainnet | Planned: after deploying, recorded only with the tester's consent | [`docs/STRANGER_TEST.md`](docs/STRANGER_TEST.md) |
| Application facts, generated from the publication, numbers only | Real (M9), tested on the sample; not generated yet, as nothing real is published | `bench/src/fermata_bench/facts.py`, [`docs/APPLICATION_FACTS.md`](docs/APPLICATION_FACTS.md) |
| Demo storyboard for the grant video, on Arc testnet | Written; not recorded | [`docs/DEMO.md`](docs/DEMO.md) |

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

## Check a published run

What anyone can check in a published run, and what needs us:

- **The anchor.** `sha256sum run.json`, then open the anchor transaction on the explorer: the
  `Anchored` event's second indexed topic is that hash. Or, from a clone,
  `pnpm -C buyer anchor verify --file <run folder>/run.json`, which also checks the contract's code
  ([docs/ANCHOR.md](docs/ANCHOR.md)).
- **The payments.** Every call in `calls.jsonl` names its Gateway transfer, and `settlements.jsonl`
  the Arc transaction that settled it.
- **The scores.** The keys (`keys.jsonl`) are published with the run, and each call in
  `calls.jsonl` has the value we parsed from the reply and its verdict, so each verdict can be
  checked against the key and the family's tolerance (`bench/src/fermata_bench/checker.py`). The
  reply text itself is not published.
- **The proofs.** Full presentations are not published, because provider data may be licensed;
  their SHA-256s are. A provider gets its own on request or in a dispute, and checks them offline
  with `fermata-attest verify --offline` against [`data/notary.json`](data/notary.json)
  ([attest/README.md](attest/README.md)).

## Reproduce it

The paid run, from setup to publishing, is [docs/RUNNING.md](docs/RUNNING.md). Everything else
runs offline or on Arc testnet.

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
FERMATA_DATA=../data/sample pnpm -C api start
```

Then open `http://localhost:8787`, or ask `http://localhost:8787/v1/recommend?family=fed_funds`.
[api/README.md](api/README.md) has the routes, the MCP tools and the container image.

Copy `.env.example` to `.env` for local settings. `.env` and `data/private/` are gitignored and
must never be committed. The buyer defaults to Arc testnet and refuses mainnet unless
`FERMATA_ALLOW_MAINNET=yes`.

## Limitations

- Only structured numeric and date facts. Open-ended research is not covered.
- Each run is one day's snapshot. Services and prices change, so every score carries its run date.
- With 60 scoring and 40 confirmation questions across families, the intervals are wide.
- We run the notary. Independent notaries are planned.
- A provider might be able to tell notarized calls apart (by latency). The sample is committed in
  advance, and the latency difference is reported.
- Our data adapters could be wrong. They are public, and providers can
  [dispute](docs/DISPUTES.md).

More in [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md).

## Prior work

- The method was used once before, in the Annealab study "Cost per verified answer on AIsa":
  [harness-lab, `studies/2026-11-28-aisa-cost-per-verified-answer`](https://github.com/bilgin-kocak/harness-lab/tree/main/studies/2026-11-28-aisa-cost-per-verified-answer).
  The checker, the question builder, the analysis and the ledger discipline come from it.
- Fermata, pay on proof for machine payments: the payment is held, the seller's HTTPS response is
  recorded with TLSNotary, and the hold is released only when that record passes a delivery check.
  It was built first on Tempo, [fermata](https://github.com/bilgin-kocak/fermata), then ported to
  Stellar, [fermata-stellar](https://github.com/bilgin-kocak/fermata-stellar), whose attestor
  this project trims and reuses. Fermata Verify takes only the evidence: it holds no payment.

## License

[Apache-2.0](LICENSE). Code copied from harness-lab (MIT) keeps its original copyright notice.
