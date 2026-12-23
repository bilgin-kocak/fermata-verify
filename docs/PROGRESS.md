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

## M2: Questions, keys and protocol (2026-12-22)

- **Checker** (`bench/src/fermata_bench/checker.py`): harness-lab's `verify.py` ported, with
  `match: "date"`, `match: "accession"` and the `wrong_period` diagnostic added. The study's own
  tests pass unchanged. Rescoring the study's 788 recorded replies with its key gives the same
  verdicts and values.
- **Builder** (`sources.py` fetches, `build.py` builds offline from a saved snapshot): a secret
  32-byte seed (`sha256` = `52ff84cf…c84c9`), the window 2019-01-01 to 2026-11-30, and 45
  companies. No pair from the AIsa study's `questions.json` or `practice.json` is used. Rows 28 to
  37 of [PORTING_NOTES.md](PORTING_NOTES.md) list where this differs from the study and the build
  prompt, including a fix to how the study chose "as first reported".
- **Sources:** 121 requests in all.
  - FRED: 4 series. The BLS API refused on its anonymous daily quota, so CPI uses FRED's
    `CPIAUCNS` mirror of the same index, and the keys say so.
  - SEC: 116 requests at 5 a second or less (the ticker file, 45 company-facts files, 45
    submissions lists and 25 older submissions pages). The `User-Agent` with the operator's contact
    address was set by a network secret, so the address never entered the container (row 36).
- **Build:**
  - Counts are exactly as the spec asks: 20 in each 10-K family (12 in split A, 8 in split B) and
    10 in each macro family (6 in A, 4 in B). The filing family has 10 filing dates and
    10 accession numbers.
  - Candidates: 310 revenue, 282 net income, 292 filing. Left out in the window:
    - 75 for the AIsa study;
    - 10 non-positive net incomes;
    - 6 figures first reported outside the fiscal year's own 10-K;
    - 19 10-Ks without their own `NetIncomeLoss` fact.
  - Every filing key is confirmed by both SEC sources: accession number and filing date. Salesforce
    FY2021 failed that check, because the two disagree on its accession number (row 37).
- **Limitation found:** 37 of the 100 keys (21 in split A) equal another period's value within the
  study's tolerances, including all 10 Treasury keys. An answer from such a period scores correct.
  This is in the protocol's limitations.
- **Protocol:** [PROTOCOL.md](PROTOCOL.md) and `config/protocol.json` set out the families,
  splits, services, 2 repetitions, the caps ($0.10 a call, $60 a run), k = 10, the
  recommendation rule and the seed commitment. Tests in Python (`test_protocol.py`) and
  TypeScript (`protocol.test.ts`) fail if the code drifts from them.
- **Freeze:** `data/freeze.json` holds the SHA-256 of 11 files: the questions, the keys, the build
  report, the protocol, its parameters, the shortlist, the checker, the builder, the fetcher, the
  seed rules and the study pairs. A CI test checks the 8 public files against it, so any change
  needs a recorded amendment. It was committed before any paid call.
- **Private files:** the seed, the source snapshot, the questions and the keys are in
  `data/private/` (gitignored). They exist only where they were made.
- **Tests:** 138 Python tests (all offline, on a synthetic snapshot) and 74 TypeScript tests.
- No payments, deployments or publication. The only requests were the 121 above, to free public
  sources.

## M3: Buyer on testnet (2026-12-22)

Built, tested offline, then run on Arc testnet against the four mock sellers through Circle's
testnet facilitator.

- **Payer** (`buyer/src/payer.ts`, `budget.ts`): our own flow on the SDK's signing schemes, not
  `GatewayClient.pay()` (PORTING_NOTES row 38). The flow, one call at a time:
  - Read the 402 requirements and pick the Arc USDC option for the service's rail: Gateway, at
    the highest batching version, or vanilla `exact`.
  - Reserve the price under both caps, then sign. The signer itself refuses any other amount.
  - Journal the signed call, send it once, and record what the seller says happened.
  - Failures before payment are retried, up to 4 attempts. Nothing is resent after signing.
- **Runner** (`buyer/src/runner.ts`, command `run.ts`):
  - The plan is numbered by service, question and rep, and `sampled(n)` comes from that number.
  - Repetition 1 of every call runs before repetition 2. Within a repetition, calls run in the
    seed's order, at most 2 at a time per service.
  - It resumes from the ledger. A call signed but never recorded is counted as paid and not
    called again (row 39).
  - The budget starts from what the run has already signed. `--dry-run` loads no key.
  - Bodies and reply text stay in `data/private/runs/<id>/`. The ledger holds their SHA-256.
- **Adapters** (`adapters.ts`, `mock-adapters.ts`): `prepare(question)` returns
  `{url, method, headers, body}` and `extract(response)` returns text ending in an `ANSWER:` line.
  Answer adapters send the question with the protocol's FORMAT instruction. Data adapters map
  `spec` to a series and period, and write the `ANSWER:` line themselves.
- **Settlement and reconciliation** (`settlement.ts`, `reconcile.ts`):
  - The poller follows each payment, by transfer id or by payer and nonce, until it is
    `completed` or `failed`. Vanilla payments are followed by their transaction receipt.
  - The reconciliation compares the ledger's `paid_usd` with the change in the Gateway balance,
    and vanilla payments with the wallet balance.
- **Mock sellers** (`mock-sellers.ts`, command `serve-mocks.ts`): answer, data,
  fails-after-payment and wrong-period, all behind the SDK's `createGatewayMiddleware`. They
  answer from six made-up fixture questions (`buyer/fixtures/mock/`), never the benchmark's.
- **Scoring** (`fermata-bench score`): runs the frozen checker on each paid reply and writes
  `scored.jsonl`. Calls without a paid reply are `no_answer`.
- **Tests:** 106 TypeScript and 140 Python, all offline.
  - The mock sellers run behind the real middleware, with a local stand-in for the Gateway API.
    The stand-in checks each EIP-712 signature and refuses a nonce it has already settled.
  - Covered: caps refused before signing, one paid send even when the connection drops,
    fails-after-payment recorded as paid and failed, resume, the in-flight journal, a changed
    plan refused, polling to completed and failed, reconciliation, and the dry run from the
    command line.
- **Arc testnet:**
  - Buyer and seller keys were made for Arc testnet only (`data/private/testnet/`, gitignored).
    The operator funded the buyer with 20 testnet USDC from the Circle faucet.
  - `wallet.ts deposit 1` put 1 USDC into Gateway. Gas for the approval and the deposit was
    0.003575 USDC.
  - The dry run read the four quotes from the real facilitator: 48 calls at $0.001.
  - Run `testnet-m3-1` (6 fixture questions × 4 mocks × 2 reps, caps $0.01 a call and $0.10 a
    run) made 48 paid calls, each sent once.
    - Results: 36 HTTP 200 and 12 HTTP 500 from fails-after-payment, all 12 paid.
    - Latency was 0.14 to 0.51 s a call. All calls used batching version 2.
  - Every payment reached `completed`, in one onchain batch transaction to the GatewayWallet
    (receipt status 1).
  - **What `transaction` is:** the Gateway transfer id (row 12).
  - **Reconciliation:** the ledger's $0.048 matched the Gateway balance change, $1.000 to $0.952,
    to the cent. The seller's Gateway balance shows the same $0.048.
  - A resume of the finished run made no calls.
  - Run `testnet-m3-2` (4 calls) showed two more things:
    - The payer is charged at settlement, before batching. `pendingBatch` is the recipient's
      incoming amount (row 43).
    - A batch can take 15 minutes (row 45). It also reconciled to the cent.
  - **Scoring** with the fixture keys gave the expected results:
    - answer and data: 12 of 12 correct;
    - fails-after-payment: 12 `no_answer`;
    - wrong-period: 12 `wrong`, all flagged `wrong_period` with the neighbouring period.
  - The run folders are in `data/runs/`: ledger, settlements, reconciliation, scored calls and
    manifest. Reply text and bodies stay in `data/private/runs/`.
- **Fixed during the testnet run:** reconciling run 1 again after run 2 read the live balance,
  which already included run 2's spending. A run's closing balance is now the next run's opening
  balance (row 45). Both runs reconcile to zero.
- Testnet only. No mainnet use and nothing published.

## M4: Sampled proofs, on testnet (2026-12-22)

- **`attest/`**: fermata-stellar's attestor (`c5d99a52`), trimmed. It keeps `notary`, `prove` and
  `verify --offline`, on TLSNotary v0.1.0-alpha.15 (rev `47aee45b`), and drops `serve`,
  `hashes`, the Stellar and escrow code, and keccak hashes (PORTING_NOTES row 49). Added:
  - `keygen` and `pubkey` for the notary key;
  - redaction of both x402 payment headers, `X-PAYMENT` (v1) and `PAYMENT-SIGNATURE` (v2), checked
    against `@x402/core` (row 46);
  - a phase in every result (`setup`, `handshake`, `sent`). Only `setup` is retried, and `sent` is
    set before any application data goes to the seller. The original retried every failure (row 47);
  - one JSON result for every outcome, the response as read (`--response-out`) even when
    notarization fails, and a fix for a hang after a failed TLS session (row 50).
- **Notary key**: made with `keygen` into `data/private/notary.key` (gitignored). The public key is
  published in [`data/notary.json`](../data/notary.json). We run this notary.
- **Buyer** (`buyer/src/prover.ts`, `runner.ts`, command `run.ts --prove`): for each call where
  `sampled(n)` is true:
  1. The payer reads the 402 requirements, checks the caps and signs with the SDK's scheme, as for
     any call.
  2. The signed request goes through `fermata-attest prove`: a fresh process per attempt, headers on
     stdin, one proof at a time.
  3. The presentation goes to `data/private/runs/<id>/presentations/`, is verified offline against
     the published key, origin, target, method, status and response hash, and its SHA-256 goes in
     the ledger. `prove_status` is `proved` only after that check passes.
  - **Never paying twice.** A failure in `setup` is retried with the same signed request. After
    `handshake` (the seller was not sent the request) the same signed request, with the same nonce,
    goes out once by plain `fetch`, and the call is `unprovable` with the reason. After `sent`, or
    with no result from the prover, nothing more is sent.
  - Every paid request carries the same headers whether proved or not (row 52). The record's
    `proof` field holds the phase, attempts, timings and sizes.
- **Mock sellers over HTTPS**: `serve-mocks.ts --tls-dir` with a test CA
  (`attest/scripts/gen-test-ca.sh`), plus a TLS 1.3-only listener (`--tls13-port`). The run's
  `mock-answer-tls13` service exercises the unprovable path.
- **Tests:** 123 TypeScript and 140 Python, and in Rust 14 unit tests and 5 integration tests with
  real MPC-TLS sessions. New:
  - each branch of the proving transport against a scripted prover;
  - an end-to-end runner test with the real prover and notary behind the real seller middleware,
    which checks that each payment is settled exactly once;
  - the attestor's tests: the seller sees one paid request, the payment header is hidden, a
    TLS 1.3-only seller is never sent the request, a failure after sending is not retried, and a
    wrong key, tampered byte or wrong roots fail verification.
  - CI has a new job that builds the attestor and runs all of these.
- **Arc testnet**, mock sellers over HTTPS, our notary, Circle's testnet facilitator:
  - `k = 3` for these runs, not the protocol's 10, so every path is exercised. Each run has its own
    seed.
  - **Run `testnet-m4-1`**: 60 paid calls, 15 sampled.
    - 10 proved, all of them to TLS 1.2 sellers, including 1 to fails-after-payment, which was
      proved with its HTTP 500.
    - 5 unprovable, all to the TLS 1.3 seller, in phase `handshake`. Each was answered by one plain
      send.
    - Every presentation was checked again offline from the files: the SHA-256 matched, the
      published key verified, the response hash matched the ledger, and `payment-signature` was the
      only hidden header. With Mozilla's roots alone, every presentation was refused (the mocks
      use a test CA).
    - All 60 transfers `completed`. The ledger's $0.060 matched the Gateway balance change,
      $0.948 to $0.888, to the cent.
    - Scoring with the fixture keys gave the same results as M3. The TLS 1.3 service got 12 of 12
      correct.
  - **Run `testnet-m4-2`**, after the header change of row 52: 60 paid calls, 19 sampled.
    - 17 proved, including 5 to fails-after-payment, and 2 unprovable to the TLS 1.3 seller.
      Every sampled call was proved or marked unprovable on its first attempt.
    - All 17 presentations were checked again offline, as in run 1.
    - All 60 transfers `completed` in one batch transaction. The ledger's $0.060 matched the
      Gateway balance change, $0.888 to $0.828, to the cent.
    - Scoring gave the same results as run 1.
  - In both runs, 34 sampled calls: 27 proved, and 7 unprovable with a reason. All 27
    presentations verify offline.
  - **Latency** (row 52): proved calls took a median 0.27 s and 0.29 s in the two runs, against
    0.17 s for unsampled calls. The prover's 1.5 to 1.8 s per proof is mostly MPC work with the
    notary, before the seller is contacted. Requests were at most 1,931 bytes, against a
    `max_sent` of 6,144.
- **Not done yet:** no real seller has been proved. This container's outbound HTTPS is intercepted
  by a proxy, so M5 must prove from a machine that reaches sellers directly (row 54). M5 also has
  to check each real seller's TLS version, and how many sellers this build cannot prove (row 48).
- Testnet only. No mainnet use and nothing published.

## M5: Real adapters and the mainnet dry run (2026-12-22), at its funding checkpoint

- **Adapters** (`buyer/src/adapters/`), one file per shortlisted service. Each is written from the
  service's listing, its provider's published API reference and its 402 challenge; each file's
  header names its sources, and PORTING_NOTES rows 55 to 62 record what differs.
  - **Answer services** (Perplexity via Orthogonal, Exa answer via AIsa, Airscale via Orthogonal):
    - the question and the FORMAT instruction go in the one field the API documents (`prompt` or
      `query`), with every provider option at its default;
    - the reply is the service's own text. A soft timeout or `found: false` is a failed reply with
      its reason.
  - **Data services.** Each picks the asked period out of the response, or answers
    `ANSWER: unknown` if it is not there, and writes a line saying which row it read:
    - Financial Datasets income statements: `revenue`, or `net_income` for net income attributable
      to shareholders, in USD millions, from the original 10-K for the period end (±7 days);
    - filings: the filing date or accession number of the earliest 10-K for the period;
    - CPI: `change_12m_pct` of `cpi_all_nsa`;
    - yield curve: `10_year`;
    - interest rates: the mean target-range midpoint over the month (row 57);
    - SqueezeOS FRED: the asked date's observation, or for CPI the 12-month change computed from
      the index and rounded as the keys are (row 58).
  - `realServices` runs each service only on the families `services.yaml` declares. A shortlisted
    service without an adapter is an error. `extract` now receives the question (row 61).
- **Fixtures** (`buyer/fixtures/adapters/`):
  - synthetic bodies in each documented shape, with made-up figures. Raw responses can't be
    published, and none has been paid for;
  - the payment terms recorded from the dry run, which the tests check `services.yaml` against.
- **Runner** (`run.ts`) has three kinds of run:
  - **benchmark**: the frozen questions of one split (A by default) and the committed seed,
    checked against `protocol.json`. Every frozen file is checked against `freeze.json` first, and
    the run refuses to start without `--prove`;
  - **pilot**: the shortlist on another questions file, with its own seed;
  - **mock**: the mock sellers, testnet only.
  - A dry run of the shortlist loads no key and signs nothing, so it reads mainnet without
    `FERMATA_ALLOW_MAINNET`. Every paid run still needs it.
- **Prover limits** (rows 63 and 64). A 40 kB response overflowed the old 16 KiB receive limit
  after sending, which on a real call means paid and lost. Now:
  - receive limit 128 KiB, which costs nothing on small responses;
  - paid fetch 180 s, proving attempt 200 s, notary session 240 s.
  - `attest/scripts/check-tls.sh` checks a seller's TLS support from the machine that will prove
    (row 65).
- **Mainnet dry run** (`data/dry-runs/2026-12-22T13-54-46.329Z.json`): split A, 2 repetitions, one
  unpaid request per service. Every service was quoted at its listed price, with the same `payTo`
  as in M1:

  | Service | Rail | Calls | Price | Estimate |
  |---|---|---|---|---|
  | `c-f7fd7f97` Perplexity via Orthogonal | Gateway | 120 | $0.010856 | $1.302720 |
  | `c-f5855c0d` Exa answer via AIsa | Gateway | 120 | $0.100000 | $12.000000 |
  | `c-0a40a7a5` Airscale via Orthogonal | Gateway | 120 | $0.002044 | $0.245280 |
  | `c-80140fc1` FD income statements | Gateway | 48 | $0.025 | $1.200000 |
  | `c-61a74007` FD filings | Gateway | 24 | $0.025 | $0.600000 |
  | `c-8ed1ecc8` FD CPI | Gateway | 12 | $0.025 | $0.300000 |
  | `c-855c3bfc` FD yield curve | Gateway | 12 | $0.025 | $0.300000 |
  | `c-f07da905` FD interest rates | Gateway | 12 | $0.025 | $0.300000 |
  | `c-03cdf0a3` SqueezeOS FRED | vanilla | 48 | $0.001 | $0.048000 |
  | **Total** | | **516** | | **$16.296000** |

  - $16.248 is on Gateway and $0.048 on vanilla.
  - The full challenges are kept in `data/private/dry-runs/`, because they echo the request URL
    (row 60).
- **Tests:** 164 TypeScript (41 new, for the adapters, the shortlist and the recorded terms) and
  140 Python. In Rust, 14 unit tests and 5 integration tests. Clippy is clean.
- **Not done yet:**
  - no paid mainnet call, so no adapter has seen a real response;
  - the run needs approval of the amount and a funded buyer wallet;
  - proofs need a machine that reaches the sellers directly (row 54).
- **Approved at the checkpoint (2026-12-22):** up to $20 USDC on Arc mainnet for a pilot and
  split A, with four decisions:
  - **Amendment 1** drops `c-f07da905` (FD interest rates), before any paid call
    (`fermata-bench amend`; PROTOCOL.md lists it). A new dry run: **504 calls, $15.996**.
  - SqueezeOS is kept as frozen.
  - The run goes on a machine that reaches the sellers directly. The steps are in
    [RUNNING.md](RUNNING.md); `scripts/private-bundle.sh` moves `data/private/` there encrypted
    to that machine's key, checks every hash, and leaves `verify-freeze` to check the frozen
    files.
  - A **pilot** first: `fermata-bench pilot` builds four real questions that no frozen question
    asks. That is 9 paid calls ($0.2149), all proved, to check every adapter, response size and
    seller against a paid response.
- **Wallet helper on mainnet:** `wallet new buyer` makes the dedicated key on the run machine and
  writes it to that machine's `.env`. `deposit` needs `FERMATA_ALLOW_MAINNET=yes` and keeps
  Gateway at most at `MAX_TOTAL_USD`.
- **Tests:** 170 TypeScript and 147 Python.
- **Private files moved (2026-12-22):** `data/private/` went to the run machine as one file
  encrypted to the operator's SSH key (`scripts/private-bundle.sh`, 238 files), and
  `verify-freeze` printed `freeze ok` there. That machine, which reaches the sellers directly,
  runs the pilot and split A with [RUNNING.md](RUNNING.md).
- **Correction (2026-12-23):** that `freeze ok` did not show the private files were there:
  `verify-freeze` skipped missing private files, and a fresh checkout on the run machine had none.
  It now fails when one is missing (`--public-only` allows it, for CI), and the bundle was sent again
  (248 files, encrypted to the same SSH key).

## M6: Scoring and analysis (2026-12-22), built before the paid run

The paid run has not happened yet, so M6's code was built and tested on synthetic runs and on the
committed testnet runs. The real scoring happens after split A, on the run machine (RUNNING.md
steps 8 and 9).

- **`fermata-bench analyze`** (`bench/src/fermata_bench/analyze.py`, `report.py`), ported from
  harness-lab's `stats.py` and the AIsa study's `analyze.py`. For each service and family it
  reports:
  - n (calls planned), correct, wrong with `wrong_period`, abstained, and no_answer by cause;
  - paid but not delivered;
  - accuracy with a 95% bootstrap interval over questions (10,000 resamples, seed 0);
  - cost and cost per correct answer, in exact USDC;
  - median latency, and listed, quoted and paid prices.

  Per run, it also reports proofs, the latency and correct share of sampled against unsampled
  calls, and the reconciliation. The method is in [METHODOLOGY.md](METHODOLOGY.md).
- **The recommendation rule** comes from `protocol.json` and applies on split A only. Costs are
  ranked exactly, not as rounded. The pick and the runner-up are also compared question by
  question (bootstrap and sign test). That comparison decides nothing.
- **Split-B confirmation.** The protocol confirms each family's pick and runner-up, which is a set
  of (service, family) cells; M5's `--services` could only pick whole services.
  - `analyze` writes `confirmation-plan.json` with the cells and an estimate.
  - `run.ts --plan` runs only those cells (`buyer/src/confirmation.ts`) and records the plan's
    hash in the manifest.
  - `analyze --confirm` applies the same ranking to split B and reports confirmed, not confirmed,
    or not run. A lone pick is reported as compared with nothing.
- **Charts:** one per family, as SVG and PNG. They show accuracy with its interval and cost per
  correct answer, with the pick and runner-up marked. A rerun writes the same bytes.
- **Sample:** [`data/runs/testnet-m4-2/analysis/`](../data/runs/testnet-m4-2/analysis/), mock
  sellers on Arc testnet. There, `mock-fails-after-payment` is paid and never delivers: it is
  charged for every call and is never picked. `mock-wrong-period` is wrong on every call, each
  one flagged `wrong_period`.
- **Checks.** The bootstrap and sign test give harness-lab's exact values on the same inputs.
  matplotlib and PyYAML are now bench dependencies.
- **Tests:** 174 TypeScript (4 new, for the plan) and 168 Python (21 new).
- **Not done yet:**
  - no real service scored, so no pick exists;
  - the split-B spend needs its own approval once split A is analysed.

## M7: Anchor on Arc (2026-12-22), on testnet, at the mainnet deploy checkpoint

- **ScoreAnchor** (`contracts/src/ScoreAnchor.sol`): `anchor(root, uri)` emits
  `Anchored(publisher, root, uri, timestamp)` and refuses a zero root. No owner, no upgrade path,
  no storage, not payable.
  - Built with Arc Foundry (`arc-forge`, built here from source at `v0.8.0-4`), solc 0.8.39, EVM
    `osaka`.
  - 6 Solidity tests, one a fuzz test (512 runs). They check the event's topic and the function's
    selector against the ones the tool uses.
  - CI installs the Arc Foundry release (its SHA-256 checked), builds and tests, and fails if the
    committed artifact differs from the build.
- **Run file** (`bench/src/fermata_bench/runfile.py`, `fermata-bench run-file` and `root`): one
  JSON document per run, every field through an allow-list.
  - In: manifest, freeze, questions, keys (when given), calls, settlements, reconciliation and the
    public analysis.
  - Out: reply text, ANSWER lines, file paths, raw Gateway records, the notary's host and the
    seed. An extract error, which can quote a reply, is cut to `extract failed`.
  - Written in RFC 8785 canonical form, so `sha256sum` of the file is the root
    ([ANCHOR.md](ANCHOR.md)). Python uses Trail of Bits' `rfc8785`; TypeScript checks the same
    bytes with the RFC's appendix algorithm.
- **Anchor tool** (`buyer/src/anchor.ts`, `pnpm -C buyer anchor`): `deploy`, `anchor`, `verify`,
  `root`.
  - `deploy` checks that the code at the new address is the artifact's runtime code.
  - `anchor` refuses a file that is not canonical, simulates the call, sends it once, and checks
    the event before writing `anchor.json`.
  - `verify` signs nothing, and re-checks the file, the deployment, the code and the event.
  - Records are never overwritten. Mainnet needs `FERMATA_ALLOW_MAINNET=yes`, as for paid runs.
- **On Arc testnet:**
  - ScoreAnchor is deployed at `0xFd82924Cb8652e2F58f4f3E9e3C6673800882990`, in
    `0x2c257264…344e83`, for 0.0035 USDC of gas.
  - The `testnet-m4-2` run file, against mock sellers, is anchored with root `0x09a1c8cd…0485cc`
    in `0x97f8bd5f…5d20fbb`, for 0.00065 USDC.
  - `verify` passes.
- **Tests:** 188 TypeScript (14 new), 176 Python (8 new) and 6 Solidity.
- **Approved in chat (2026-12-22):**
  - one mainnet deploy, and anchors of the split-A and split-B run files;
  - uri `urn:fermata-verify:run:<run_id>`;
  - gas from the buyer wallet, about 0.005 USDC.
  The tool enforces the uri, a mainnet run and a written reconciliation
  ([RUNNING.md](RUNNING.md) step 10).
- **Not done yet:** the mainnet deploy and anchors run on the machine that holds the mainnet key,
  after the paid split-A run is reconciled, so none has happened yet.

## M8: Publish (2026-12-22), built on the testnet sample, at the reports checkpoint

- **Private provider reports** (`fermata-bench provider-reports`, `bench/src/fermata_bench/reports.py`).
  - One report per provider: its numbers in each family, with its rank. Then every call of its
    that was not correct, with:
    - the question, our key, the key's source and tolerance;
    - its parsed reply and ANSWER line, and the error;
    - the evidence hashes: body SHA-256, and for a sampled call its presentation's SHA-256 and
      proof status;
    - the payment and the settlement transaction.
  - It ends with how to dispute ([DISPUTES.md](DISPUTES.md)). Written as Markdown and JSON to
    `data/private/reports/<run_id>/`; the command refuses any folder outside `data/private/`.
- **Publish step** (`fermata-bench publish`, `bench/src/fermata_bench/publish.py`).
  - It splits the anchored run file into `data/published/<run_id>/`, with the analysis, the
    services and how they were paid, and the protocol files. It updates `index.json`, which holds
    every file's SHA-256, and copies the notary's public key.
  - It refuses:
    - a run file that is not the anchored one;
    - a run without keys;
    - an analysis folder that differs from the run file;
    - protocol files that differ from the freeze;
    - a split-B run without the run it confirms;
    - a mock run in `data/published/`, or a real one in the sample.
  - `data/sample/` is the testnet run `testnet-m4-2` against mock sellers, published that way; a
    test rebuilds it byte for byte.
- **API and MCP server** (`api/`: Hono, `@modelcontextprotocol/sdk`).
  - HTTP: `GET /v1/tasks`, `/v1/scores?family=&split=`, `/v1/recommend?family=&max_price_usd=&min_accuracy=`,
    `/v1/runs/:id`, and the published files under `/data/`.
  - MCP: `list_tasks`, `get_scores` and `recommend_service`, over stdio and stateless streamable
    HTTP at `/mcp`.
  - `recommend` walks the ranking the frozen rule produced and returns the first service within
    the caller's price and accuracy limits. It returns the service's resource URL, its x402 terms
    with a `max_amount_usd`, its split-B status and links to the evidence. It never ranks anew.
  - Free, read-only, no key. Answers from the sample say they are sample data.
- **Site** (`site/`): built from the same queries as the API.
  - One page per family: every service with its accuracy and interval, cost per correct answer,
    price, latency, settlement transactions on the Arc explorer, and the run date on every row.
  - A page per run with its anchor, reconciliation and file hashes.
  - The method, protocol, limitations, disputes and anchor docs. The API serves the built site,
    so one process serves everything.
- **Image** (`Dockerfile`, `.dockerignore` as an allow-list): builds the site over a publication
  and serves it with the API. Built and run here on the sample. No secret is needed or included,
  and it runs as an unprivileged user.
- **Tests:** 226 TypeScript (23 api, 15 site, 188 buyer), 193 Python (17 new), 6 Solidity.
- **Not done yet:**
  - Nothing real is published and nothing is deployed: there are no real results until the paid
    run. The provider reports for it are the next stop ([RUNNING.md](RUNNING.md) step 11).
  - Publishing and deploying each need approval (steps 12 and 13).

## M9: Outside agent and application material (2026-12-22), built on the testnet sample

- **Outside-agent example** ([`examples/outside-agent/`](../examples/outside-agent/README.md)).
  - A README for someone outside the project: install the Circle CLI, log in (the first login
    creates the Arc wallet), fund it and deposit to Gateway; add the MCP server to Claude Code
    (HTTP or stdio) or Claude Desktop (custom connector, or the config file for a local server);
    ask; let the agent call `recommend_service`; inspect the service, estimate, then pay once with
    `circle services pay ... --max-amount <max_amount_usd>`. The CLI's flags were read from
    `@circle-fin/cli` 1.5.1's own help; the differences are PORTING_NOTES rows 71 to 75.
  - `pay-recommended.mjs` does the same without an LLM and with no dependencies. With no request
    it shows the input schema and stops; with a request it estimates and prints the pay command;
    only `--pay` pays, once, capped at the published price, and a failed paid request is not sent
    again. It refuses a wallet on another network than the score's.
  - Its tests run it against the sample API with a stand-in for the Circle CLI that records each
    call.
- **Application facts** (`fermata-bench application-facts`, `bench/src/fermata_bench/facts.py`).
  Numbers only, each read from a publication: runs, questions, calls, USDC charged and the
  reconciliation, accuracy and cost-per-correct ranges, each family's pick with its split-B
  status, sampled proofs by status with the latency of sampled and other calls, anchors, links. It
  refuses to write the sample to `docs/APPLICATION_FACTS.md`, which stays a stub until a real run
  is published.
- **Demo storyboard** ([DEMO.md](DEMO.md)): the problem, a code tour with a file and line per
  stop, live mainnet calls outside the frozen set, the scores changing when split B is published,
  and the outside agent paying.
- **Stranger test** ([STRANGER_TEST.md](STRANGER_TEST.md)): the procedure and the entry
  template, with consent before anything is written. No test yet.
- **README** in its final shape: what it is, what's live, using it from an agent, real vs
  planned, what a reader can check in a published run, how to reproduce it, limitations, license,
  and prior work (the harness-lab study, Fermata on Tempo and on Stellar).
- **Tests:** 236 TypeScript (10 new, in the example), 198 Python (5 new), 6 Solidity.
- **Not done yet:** everything that needs the paid run. The run itself, publishing, deploying,
  the outside agent end to end on mainnet, the application facts, the stranger test and the demo
  recording all follow it ([RUNNING.md](RUNNING.md) steps 6 to 14), and each spend, publication
  and deployment needs approval.

## Grant-ready on Arc testnet (2026-12-23)

- **Decision:** nothing runs on mainnet for now. The paid run against the real services is the
  grant's first milestone ([RUNNING.md](RUNNING.md) keeps its steps). Circle's grant FAQ asks for a
  working product and at least one Circle integration shown on video, and does not require mainnet.
- **`scripts/demo-testnet.sh`:** the whole flow on Arc testnet in one command, for the video, with
  `--pause` between parts. It forces the testnet settings for every command, so the buyer uses the
  testnet key even when `.env` holds a mainnet one, and nothing can reach mainnet.
- **Run `testnet-demo-cloud-1`:**
  - 30 paid calls of $0.001 through Gateway: 5 test sellers, 6 fixture questions, 1 repetition.
  - 10 sampled: 8 proved (including 2 to the seller that fails after payment) and 2 unprovable to
    the TLS 1.3 seller, each on its first attempt.
  - All 30 transfers `completed` in one settlement transaction, about ten minutes after the run.
  - The ledger's $0.030 matched the Gateway balance change, $0.828 to $0.798, to the cent.
  - Scores as in M4: 6 of 6 correct for answer, data and TLS 1.3; 6 `no_answer` for the seller
    that fails after payment; 6 wrong with `wrong_period` for the wrong-period seller.
  - The run file is anchored on Arc testnet in `0xdfa4c51d…b44c0`.
- **`scripts/private-bundle.sh pack-testnet`** sends only the testnet keys and the test sellers'
  TLS keys. `unpack` now decrypts into a folder inside `data/private/`, checks every hash, refuses a
  file already there with other contents and skips an identical one, so a second bundle can follow
  the first.
- **[RUN_WITH_CLAUDE.md](RUN_WITH_CLAUDE.md)** is now the testnet demo for Claude Code on the
  recording machine, in one go and in auto mode. [DEMO.md](DEMO.md) is the storyboard on Arc
  testnet.
