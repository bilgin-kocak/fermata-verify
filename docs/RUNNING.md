# Running the first mainnet run (M5)

The steps for the machine that runs the paid run. Approved in chat at the M5 checkpoint, on
2026-12-22: up to $20 USDC on Arc mainnet for a pilot and split A, after amendment 1
([PROTOCOL.md](PROTOCOL.md#amendments)). The mainnet dry run that day quoted split A at **$15.996
for 504 calls** and the pilot at **$0.2149 for 9 calls**. Nothing is published from this run until
that is approved separately.

The machine must reach the sellers directly. Through a proxy that re-terminates TLS, as in the cloud
containers this project was built in, the proofs would be of the proxy's connection and cannot be
made ([PORTING_NOTES.md](PORTING_NOTES.md) row 54).

This mainnet run is the grant's first milestone and has not been run. The demo on Arc testnet,
which needs no mainnet funds, is [RUN_WITH_CLAUDE.md](RUN_WITH_CLAUDE.md).

## 1. Set up

Requirements: git, Python 3.12 with [uv](https://docs.astral.sh/uv/), Node 22.19+ with pnpm 10,
Rust through rustup (the toolchain is pinned in `attest/rust-toolchain.toml`), OpenSSL and
[age](https://age-encryption.org).

```bash
git clone https://github.com/bilgin-kocak/fermata-verify.git
```

```bash
cd fermata-verify && uv sync --locked && pnpm install --frozen-lockfile
```

```bash
(cd attest && cargo build --release --locked)
```

Run it from inside `attest/`, as here: rustup reads the pinned version (Rust 1.95.0, in
`attest/rust-toolchain.toml`) from the folder the command runs in and installs it on first use.
From the repo root it uses your default toolchain and fails with `requires rustc 1.95`. If
`rustup --version` is not found, cargo came from Homebrew or conda, which ignore the pin: install
rustup from [rustup.rs](https://rustup.rs) and make sure `which cargo` shows `~/.cargo/bin/cargo`.

## 2. The private files

Already done on a machine where `uv run fermata-bench verify-freeze` prints `freeze ok` in an
earlier checkout: copy that checkout's `data/private/` into the new one instead, then run the same
check. `data/private/` (the hidden questions and keys, the seed, the notary key, the source snapshot and
the pilot questions) comes from the machine that built it as one file encrypted to this machine's
public key. Make the key pair here and give only the public key:

```bash
age-keygen -o ~/.fermata-transfer.key
```

An SSH key works too (`cat ~/.ssh/id_ed25519.pub` for the public key, `~/.ssh/id_ed25519` as the
identity below). Save the bundle you receive in the repo folder, then:

```bash
scripts/private-bundle.sh unpack ~/.fermata-transfer.key fermata-private.age
```

```bash
uv run fermata-bench verify-freeze
```

It must print `freeze ok`: the frozen private files match `data/freeze.json`. Delete
`fermata-private.age` afterwards; keep a backup of `data/private/` somewhere private.

## 3. Check the sellers' TLS

This TLSNotary build proves only TLS 1.2 with AES-128-GCM on P-256 (PORTING_NOTES row 48). A seller
that fails here is still paid and scored, and its sampled calls are recorded as `unprovable`.

```bash
attest/scripts/check-tls.sh np.orthogonal.com api.aisa.one squeezeos.scriptmasterlabs.com
```

## 4. The buyer wallet

Make `.env` from the template with the mainnet settings. `FERMATA_ALLOW_MAINNET` stays out of the
file and is given per command.

```bash
cp .env.example .env && sed -i.bak -e 's/^FERMATA_CHAIN=.*/FERMATA_CHAIN=arc/' -e 's/^MAX_TOTAL_USD=.*/MAX_TOTAL_USD=20/' .env && rm .env.bak
```

Make the dedicated buyer key. It is written to `.env` and only its address is printed; `.env` is
then the only copy of the key, so back it up privately.

```bash
pnpm -C buyer wallet new buyer
```

Send about 21 USDC on Arc mainnet to that address, then check it arrived:

```bash
pnpm -C buyer wallet balances buyer
```

Move 20 USDC into Gateway. The rest stays in the wallet: gas for the deposit (USDC is gas on Arc)
and SqueezeOS, which is paid by a plain USDC transfer ($0.05 in all).

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer wallet deposit 20
```

## 5. Start the notary

In its own terminal, left running for steps 6 and 7. It trusts Mozilla's roots, because the
sellers are real.

```bash
attest/target/release/fermata-attest notary --key-file data/private/notary.key --roots mozilla
```

## 6. Pilot

Nine paid calls on questions outside the frozen set, every one of them proved (`--k 1`): each
service once (SqueezeOS twice). They check each adapter against a paid response, each response's
size against the prover's limit, and each seller's provability.

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run --run-id pilot-1-data --questions ../data/private/pilot/data.jsonl --services c-80140fc1,c-61a74007,c-8ed1ecc8,c-855c3bfc,c-03cdf0a3 --reps 1 --k 1 --prove
```

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run --run-id pilot-1-answer --questions ../data/private/pilot/answer.jsonl --services c-f7fd7f97,c-f5855c0d,c-0a40a7a5 --reps 1 --k 1 --prove
```

Score them against the pilot keys:

```bash
uv run fermata-bench score --run data/runs/pilot-1-data --keys data/private/pilot/keys.jsonl --questions data/private/pilot/data.jsonl
```

```bash
uv run fermata-bench score --run data/runs/pilot-1-answer --keys data/private/pilot/keys.jsonl --questions data/private/pilot/answer.jsonl
```

Check every call's reply in `data/private/runs/<run id>/replies.jsonl` and its proof status in
`data/runs/<run id>/calls.jsonl`. An adapter that misreads a real response is fixed (adapters are not
frozen files), and the fix is tested, before step 7.

Wait until both pilots' settlements are `completed`, so that they don't move the balances split A
reconciles against. On testnet a batch took from 2.4 to about 15 minutes (PORTING_NOTES row 45).
Poll again as often as needed, then reconcile:

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run poll --run-id pilot-1-data
```

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run poll --run-id pilot-1-answer
```

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run reconcile --run-id pilot-1-data
```

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run reconcile --run-id pilot-1-answer
```

## 7. Split A

504 calls with 2 repetitions, a tenth of them proved (k = 10, the sample fixed by the committed
seed). The run checks the frozen files and the seed first, and refuses to start without `--prove`.
It can be resumed with the same command: a call already in the ledger is never made again.

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run --run-id mainnet-a-1 --prove
```

Then poll the settlements and reconcile:

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run poll --run-id mainnet-a-1
```

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run reconcile --run-id mainnet-a-1
```

## 8. Score and analyse split A

```bash
uv run fermata-bench score --run data/runs/mainnet-a-1
```

```bash
uv run fermata-bench analyze --run data/runs/mainnet-a-1
```

It prints each family's pick and runner-up, and the size and estimate of the split-B plan. The
tables and charts are in `data/runs/mainnet-a-1/analysis/`
([METHODOLOGY.md](METHODOLOGY.md#what-the-analysis-writes)).

## 9. Split B: stop for approval

The confirmation is a separate spend, approved in chat (PROTOCOL.md). It runs only each family's
pick and runner-up, as listed in `confirmation-plan.json`. Dry-run the plan, which signs nothing,
and bring its total to the chat:

```bash
pnpm -C buyer run run --dry-run --split B --plan ../data/runs/mainnet-a-1/analysis/confirmation-plan.json
```

Only after approval, and with enough left in Gateway (`pnpm -C buyer wallet balances`):

```bash
FERMATA_ALLOW_MAINNET=yes pnpm -C buyer run run --run-id mainnet-b-1 --prove --split B --plan ../data/runs/mainnet-a-1/analysis/confirmation-plan.json
```

Poll and reconcile as in step 7, with `--run-id mainnet-b-1`. Then score it, and analyse both
runs together:

```bash
uv run fermata-bench score --run data/runs/mainnet-b-1
```

```bash
uv run fermata-bench analyze --run data/runs/mainnet-a-1 --confirm data/runs/mainnet-b-1
```

## 10. Anchor on mainnet

**Approved in chat on 2026-12-22:**
- one deploy of ScoreAnchor on Arc mainnet;
- an anchor of the split-A run file, and of the split-B run file once that run is approved and
  reconciled;
- gas paid from the buyer wallet, about 0.005 USDC in all ([PORTING_NOTES](PORTING_NOTES.md)
  row 70);
- uri `urn:fermata-verify:run:<run_id>`.

Deploy and anchor only after the run's reconciliation is written: the gas comes out of the wallet,
so it would otherwise show up as a ledger difference. The tool enforces these terms on mainnet. It
refuses any other uri, a run file without a reconciliation, and a run that did not run on mainnet.

Once approved, deploy (once per chain):

```bash
FERMATA_CHAIN=arc FERMATA_ALLOW_MAINNET=yes pnpm -C buyer anchor deploy
```

Then write the run file, anchor it, and check the anchor:

```bash
uv run fermata-bench run-file --run data/runs/mainnet-a-1 --keys data/private/keys.jsonl
```

```bash
FERMATA_CHAIN=arc FERMATA_ALLOW_MAINNET=yes pnpm -C buyer anchor anchor --file ../data/runs/mainnet-a-1/run.json --uri urn:fermata-verify:run:mainnet-a-1
```

```bash
FERMATA_CHAIN=arc pnpm -C buyer anchor verify --file ../data/runs/mainnet-a-1/run.json
```

Commit `contracts/deployments/arc.json`. The run file and its `anchor.json` stay uncommitted until
publishing is approved.

## 11. Private reports to providers: stop

Before anything is published, each provider gets its own numbers and every call of its that was
not correct, with our key, the key's source and the evidence hashes ([DISPUTES.md](DISPUTES.md)):

```bash
uv run fermata-bench provider-reports --run data/runs/mainnet-a-1 --reply-by <date>
```

It writes `data/private/reports/mainnet-a-1/<service>.md` and `.json`, and refuses any folder
outside `data/private/`. **Stop here.** The reports go to the providers by hand, and publishing
waits for their replies. A correction we accept is an amendment: rescore, write a new run file
under a new run id, and anchor it.

## 12. Publish: needs approval

Nothing is published until it is approved in chat. Then:

```bash
uv run fermata-bench publish --run data/runs/mainnet-a-1
```

It refuses a run file whose root is not the anchored one, a run without keys, tables or charts
from a different analysis, and protocol files whose hashes differ from `freeze.json`. It writes
`data/published/mainnet-a-1/` and `data/published/index.json`. A split-B run names the run it
confirms:

```bash
uv run fermata-bench publish --run data/runs/mainnet-b-1 --confirms data/runs/mainnet-a-1
```

Commit `data/published/`. The run folders `data/runs/pilot-1-*`, `mainnet-a-1/` and `mainnet-b-1/`
stay out of git even then: their `calls.jsonl` keeps each reply's ANSWER line, which is the
provider's text. The published run file leaves those lines out, and keeps the parsed value, the
verdict and the body's hash. Raw responses and full presentations stay in `data/private/` and are
never published: provider data may be licensed.

## 13. Deploy: needs approval

The image serves the site, the API, the published files and the MCP server from one process over
`data/published/`, and needs no secret:

```bash
docker build -t fermata-verify .
```

```bash
docker run -p 8787:8787 fermata-verify
```

Check it before pointing anyone at it:

```bash
curl -s localhost:8787/v1/tasks
```

```bash
curl -s "localhost:8787/v1/recommend?family=treasury_10y&max_price_usd=0.05"
```

Where it runs needs approval: any host that runs a container image will do.

## 14. After deploying: the outside agent, the facts, the demo

With the server deployed at `https://<host>`, follow
[`examples/outside-agent/README.md`](../examples/outside-agent/README.md) end to end on mainnet,
from a Circle Agent Wallet that is not the buyer's: add the MCP server, ask, estimate, then pay
one recommended call. That call spends mainnet USDC from that wallet, so it needs approval like
any other spend. The script does the same without an LLM:

```bash
FERMATA_VERIFY_URL=https://<host> node examples/outside-agent/pay-recommended.mjs --family treasury_10y --max-price 0.05 --address <wallet> --query 'start_date=2025-06-02&end_date=2025-06-02'
```

Write the application facts from the publication and commit them:

```bash
uv run fermata-bench application-facts --site-url https://<host>
```

The stranger test ([`docs/STRANGER_TEST.md`](STRANGER_TEST.md)) is someone outside the project
following the same README on their own; it is recorded only with their consent. The demo video
follows [`docs/DEMO.md`](DEMO.md); its live calls are a separate spend to approve.
