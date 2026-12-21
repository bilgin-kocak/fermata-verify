# Fermata Verify: build prompt for Claude Code

Save this file as `BUILD_PROMPT.md` at the root of a new, empty repo named `fermata-verify`, then paste
the **Kickoff** block at the bottom into Claude Code.

---

## 0. What we are building, and why

**Fermata Verify is an independent, paid-for scorecard of data services that AI agents buy on Circle's
Agent Marketplace and pay for on Arc.** For each task (a company's revenue as first reported in its
10-K, a CPI 12-month change, the 10-year Treasury yield on a given day, ...) it answers one question:
**which service gives a correct answer, and what does each correct answer cost?**

How it works:

1. We write hidden questions whose answers come from the official source (SEC EDGAR, FRED, BLS).
2. We buy an answer to each question from every shortlisted service, with real USDC on Arc.
3. A deterministic checker scores every reply. No model grades anything.
4. We publish cost per correct answer for each service, with the Arc payment record for every call,
   a committed random sample of calls notarized with TLSNotary, and each run anchored on Arc.

Context (to keep the build honest, not features to add):

- Circle's agent-economy write-up says the reputation signal is still missing, that payment volume
  doesn't prove quality, and that it wants several competing rankers built on evidence that is costly
  to fake. Its headline milestone is an outside buyer agent that discovers a service and pays it,
  with that evidence informing the next buyer.
- vet402 already measures whether paid x402 calls deliver a response (status and declared schema).
  It does not check whether the content is correct. **We build only that missing layer.**
- The method already worked once: the Annealab study "Cost per verified answer on AIsa"
  (github.com/bilgin-kocak/harness-lab, `studies/2026-11-28-aisa-cost-per-verified-answer`). Reuse
  its code and its discipline: rules fixed before running, hidden keys, held-out confirmation, a
  ledger that reconciles to the cent.

The result supports a Circle Developer Grant application. Everything must be real, reproducible and
honestly labeled.

## 1. Scope

**In scope (MVP)**

1. Discover candidate services on Arc with Circle's Discovery API. The human picks the shortlist.
2. A question builder with hidden keys from EDGAR, FRED and BLS. The protocol is committed before
   any paid call.
3. A buyer that pays per question on Arc (Gateway nanopayments, or x402 `exact` on Arc), with hard
   spending caps and a full ledger.
4. Deterministic scoring, statistics and a fixed recommendation rule.
5. TLSNotary proofs for a committed random sample of paid calls, reusing the Fermata attestor.
6. A tiny contract on Arc that anchors each published run.
7. Public results: a static site, JSON, an HTTP API and an MCP server.
8. An "outside agent" example that someone who isn't me can run: ask Fermata Verify which service to
   use, then pay that service on Arc with a Circle Agent Wallet.
9. Docs: protocol, methodology, limitations, disputes, demo storyboard and application facts.

**Out of scope. Do not build:** refunds, seller bonds, escrow, bounties, Preflight checks, tokens,
per-call payment protection, or any ranking by popularity or payment volume.

**Stretch (only after the definition of done, and only with my approval):** ERC-8004 feedback on Arc
for services that are registered agents; a paid x402 version of `/v1/recommend` listed in the Agent
Marketplace; scheduled monthly re-runs.

## 2. Ground rules

- **Money.** Nothing touches mainnet funds until I approve in chat, with the exact estimated total in
  front of me. Develop and test on Arc testnet against local mock sellers.
  - Hard caps in code: `MAX_PRICE_USD` per call (default 0.10) and `MAX_TOTAL_USD` per run
    (default 60). Read the price from the 402 requirements before signing. Refuse above the cap.
  - `GatewayClient.pay()` has no price cap of its own, so enforce ours before calling it.
  - Never resend a request after a payment was signed and sent. Retry only failures that happen
    before payment. A paid call that fails is recorded as failed, not retried.
  - A `--dry-run` mode reads every service's 402 requirements and prints per-service quotes and the
    run total without paying.
  - Expected spend for the first full run: roughly $50–100 in USDC.
- **Keys.** Never commit secrets. `.env` is gitignored and `.env.example` is committed. The buyer key
  belongs to a dedicated wallet holding only the run budget. I run the Circle CLI login myself (it
  needs my email).
- **Providers.** At most 2 concurrent requests per service. Back off on 429 and 5xx. Follow each
  listing's terms, and no load testing. **Do not publish raw response bodies or full TLSNotary
  presentations**, because provider data may be licensed. Publish hashes, extracted values and
  verdicts. Full evidence goes privately to the provider concerned, on request or dispute.
- **Honesty.** The README has a "What's real vs planned" table. Make no claim the data doesn't
  support. Say plainly that we run the notary.
- **Reuse.** Copying code from my repos (harness-lab, fermata-stellar, fermata) is fine. Add a header
  naming the source repo and commit. Don't modify those repos.
- **Commits.** Use this repo's existing git identity. Small, descriptive commits, at least one per
  milestone.
- **Checkpoints.** Stop and wait for me at every ⏸ below.
- **Facts drift.** Before using any address, chain name, endpoint or SDK method in section 3, confirm
  it against the docs: https://docs.arc.io/llms.txt and https://developers.circle.com/llms.txt. If
  something differs, follow the docs and record the difference in `docs/PORTING_NOTES.md`.

## 3. Facts to start from (verify before use)

**Arc**

- Mainnet chain ID 5042 (CAIP-2 `eip155:5042`). Testnet `eip155:5042002`. Gas is paid in USDC.
- Explorers: https://explorer.arc.io and https://explorer.testnet.arc.io
- USDC (mainnet and testnet): `0x3600000000000000000000000000000000000000`
- GatewayWallet: mainnet `0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE`, testnet
  `0x0077777d7EBA4688BDeF3E311b846F25870A19B9`
- ERC-8004 on mainnet (stretch only): Identity `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`,
  Reputation `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`, Validation
  `0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58`
- Contracts: use Arc Foundry (`arc-forge`, `arc-cast`, `arc-anvil`):
  https://docs.arc.io/arc/tutorials/install-arc-foundry.md

**Circle Agent Stack**

- Claude Code skills: `/plugin marketplace add circlefin/skills`, then
  `/plugin install circle-skills@circle`.
- Discovery API (no key): `GET https://api.circle.com/v2/x402/discovery/resources`. Parameters:
  `query`, `type`, `category`, `network` (CAIP-2), `asset`, `scheme`, `payTo`, `maxUsdPrice`,
  `supportsVanillax402`, `supportsCircleGateway`, `siwx`, `fields`, `limit` (max 200, default 50),
  `offset`. The response is `{x402Version, items, pagination: {limit, offset, total}}`. Page by
  raising `offset` until it reaches `total`.
- Buyer SDK `@circle-fin/x402-batching`:
  - `GatewayClient` from `@circle-fin/x402-batching/client`:
    `new GatewayClient({ chain, privateKey, rpcUrl? })`.
  - Methods: `deposit(amount)`, `pay(url, init)` returning
    `{data, amount, formattedAmount, transaction, status}`,
    `supports(url)` returning `{supported, requirements?, error?}`, `getBalances()`,
    `getTransferById(id)` returning `status` (received, batched, confirmed, completed or failed) and a
    nullable `txHash`, and `searchTransfers({from, to, nonce, network, status, ...})`.
  - Lower level: `BatchEvmScheme(signer)`, `CompositeEvmScheme` (routes batched versus standard
    `exact`) and `registerBatchScheme(client, ...)` for an existing x402 client.
  - The docs show the chain name `'arcTestnet'`. Find Arc mainnet's name in `CHAIN_CONFIGS`.
  - The meaning of `transaction` from `pay()` is not documented. Log it raw, resolve it through
    `getTransferById` or `searchTransfers`, and write down what it is in `PORTING_NOTES.md`.
- Seller side (mock sellers now, stretch later):
  `npm install @circle-fin/x402-batching @x402/core @x402/evm viem express`, with
  `createGatewayMiddleware`. Testnet facilitator: `https://gateway-api-testnet.circle.com`, networks
  `["eip155:5042002"]`. Reference app: https://github.com/circlefin/arc-nanopayments
- Circle CLI (Agent Wallets): `npm install -g @circle-fin/cli`; `circle wallet login <email> --testnet`;
  `circle wallet create --output json`; `circle wallet list --type agent --chain ARC-TESTNET`;
  `circle wallet fund ...`;
  `circle gateway deposit --amount 10 --address $W --chain ARC-TESTNET --method direct`;
  `circle gateway balance ...`. A paid call:
  `circle services pay <url> --address $W --chain ARC-TESTNET -X POST --max-amount 0.001 --output json`.
  Find the mainnet chain name in Circle's supported-blockchains list.

**My code to reuse**

- harness-lab, `studies/2026-11-28-aisa-cost-per-verified-answer/`:
  - `verify.py`: the deterministic checker. Replies end with `ANSWER: <number>` or
    `ANSWER: unknown`. Verdicts are `correct`, `wrong`, `abstained` and `no_answer`, with `abs` or
    `rel` tolerance.
  - `build_questions.py`: 10-K figures as first reported, from SEC XBRL companyfacts; FRED
    `fredgraph.csv` for `MORTGAGE30US`, `DGS10` and `FEDFUNDS`; the BLS API series `CUUR0000SA0`,
    cross-checked against FRED `CPIAUCNS`.
  - `analyze.py` (tables, paired bootstrap, sign test, charts), the ledger pattern in `aisa.py`,
    `run.py` (resumable and capped), and `PROTOCOL.md` with `freeze.json` (hashes committed before
    running).
  - Its answer key is public, so new questions must not reuse any of its pairs.
- fermata-stellar, `apps/attestor` (`fermata-attest`, Rust, TLSNotary pinned at git rev
  `47aee45b53e06648c1b2ad3689b367b8c923fdec`):
  - Subcommands: `notary`, `prove` (one request, repeatable `--header`, a body, writes a
    presentation, and redacts the values of `Authorization`, `Cookie` and `Proxy-Authorization`),
    `verify` (with `--offline`), `serve` and `hashes`.
  - Sampling rule from `docs/session-escrow.md`: call n is sampled when the first 4 bytes of
    `sha256(seed ‖ n as u32)`, read as a u32, are a multiple of k.
  - Keep the prover, the notary and offline verification. Remove everything Stellar- or
    escrow-specific.

## 4. Architecture

```
fermata-verify/
  bench/                   Python 3.12 + uv: questions, keys, checker, analysis (from harness-lab)
  buyer/                   TypeScript (Node 22): discovery, adapters, payments, ledger, runner
  attest/                  Rust: trimmed fermata-attest (notary, prove, verify --offline)
  contracts/               Solidity + Arc Foundry: ScoreAnchor
  api/                     TypeScript: HTTP API and MCP server over published results
  site/                    static scores site built from published JSON
  examples/outside-agent/  what an outside user runs
  config/                  services.yaml (the shortlist), protocol parameters
  data/                    runs, ledger; data/private/ (bodies, keys, presentations) is gitignored
  docs/                    PROTOCOL, METHODOLOGY, LIMITATIONS, DISPUTES, DEMO, APPLICATION_FACTS,
                           PORTING_NOTES, PROGRESS
```

Records (JSON Lines):

- **question:** `{id, family, split, question, unit, spec}`. `spec` holds structured fields for data
  adapters, for example `{cik, ticker, fiscal_year, metric}` or `{series, date}`.
- **key** (private until publication): `{id, value, tolerance | match, source, source_url, as_of}`,
  plus the full series used to build it, for the wrong-period check.
- **call:** `{run_id, service_id, endpoint, question_id, rep, scheme, quoted_usd, paid_usd,
  http_status, latency_s, transaction, transfer_id, settlement_status, settlement_tx,
  response_sha256, sampled, presentation_sha256, prove_status, verdict, parsed, answer_line,
  diagnostic, error, started_at, finished_at}`.

## 5. Milestones

Each milestone ends with passing tests, a commit and a short entry in `docs/PROGRESS.md`.

**M0: Scaffold.** The layout above, uv and pnpm workspaces, `.env.example`, `.gitignore`
(`data/private`, `.env`, keys), an Apache-2.0 LICENSE, CI on GitHub Actions running the Python and
TypeScript tests with no secrets, and a README skeleton with the "What's real vs planned" table.
⏸ Stop for review.

**M1: Discovery.** `buyer/src/discover.ts` pages through the Discovery API for
`network=eip155:5042`, including category `FINANCIAL_ANALYSIS`, with the queries `sec`, `filing`,
`10-k`, `edgar`, `earnings`, `fundamentals`, `cpi`, `inflation`, `treasury`, `fred`, `macro`,
`answer` and `search`.
- Output `data/candidates.csv`: provider, resource URL, method, price, schemes (Gateway or vanilla
  x402), category, description, and any input or output schema.
- For each candidate, read the 402 requirements (`supports(url)`) to confirm Arc and the price,
  without paying.
- Classify each one as `answer` (answers a natural-language question), `data` (a structured endpoint
  we can map deterministically) or `search-only` (returns documents; left out of the MVP).
- ⏸ I pick 5–10 services into `config/services.yaml`, each with the families it claims to cover.

**M2: Questions, keys and protocol.** Port `build_questions.py` to `bench/`. Use a new `SEED` and
the window 2019-01-01 to 2026-11-30. Exclude every (series, period) and (company, fiscal year) pair
that appears in the harness-lab study's `questions.json`. Write 100 questions, stratified into 60 for
split A (scoring) and 40 for split B (confirmation):
- 20 `tenk_revenue` and 20 `tenk_net_income`: as first reported in the 10-K, from SEC XBRL
  companyfacts. Send a descriptive `SEC_USER_AGENT` with a contact email and stay at or below 10
  requests a second. USD millions, `rel` tolerance 0.5%.
- 20 `tenk_filing`: the filing date (ISO) or the accession number of a 10-K, from the EDGAR
  submissions API, matched exactly.
- 10 each of `cpi_12m`, `mortgage_30y`, `treasury_10y` and `fed_funds`, with the study's tolerances
  and sources.

Then:
- Extend the checker with `match: "date"` and `match: "accession"` (normalize, then compare
  exactly), and keep its existing tests passing.
- Add a `wrong_period` diagnostic: a wrong answer that equals the same series' value for another
  period, or the same company's figure for another fiscal year (within tolerance). This was the main
  failure in the AIsa study.
- Keep keys in `data/private/`, out of git.
- Write `docs/PROTOCOL.md`: families, splits, services, 2 repetitions, the caps, the sample rate k
  (default 10), the recommendation rule, and the seed commitment `sha256(seed)`.
- Write `freeze.json` with the sha256 of the questions, keys, protocol, checker and config. Commit it
  before any paid call. ⏸ Review.

**M3: Buyer on testnet.** Build mock sellers on Arc testnet with `createGatewayMiddleware`: one
answer-type, one data-type, one that fails after payment, and one that answers with the wrong
period. Then build the runner, `buyer/src/run.ts`:
- Resumable: skip `(service, question, rep)` triples already recorded.
- At most 2 concurrent requests per service; caps enforced before signing; `--dry-run`.
- Appends one ledger line per call.
- A settlement poller (`getTransferById` or `searchTransfers`) that follows each payment until it is
  `completed` or `failed`.
- A reconciliation report: the sum of `paid_usd` against the change in the Gateway balance, as in the
  study.
- An adapter interface: `prepare(question)` returns `{url, method, headers, body}`, and
  `extract(response)` returns reply text ending in an `ANSWER:` line.
  - Answer adapters send the question with the study's FORMAT instruction.
  - Data adapters map `spec` onto the endpoint and render `ANSWER: <value>` themselves.
- Tests run against the mocks. ⏸ Review.

**M4: Sampled proofs, on testnet.** Trim `fermata-attest` into `attest/` (notary, prove,
`verify --offline`, with Stellar code removed). Add the x402 payment headers to the redacted header
values: `X-PAYMENT` in v1 and `PAYMENT-SIGNATURE` in v2 (check the spec). Then, for each call where
`sampled(n)` is true:
1. Read the 402 requirements.
2. Build the payment header with the same scheme the SDK uses.
3. Send the paid request through `fermata-attest prove`.
4. Store the presentation privately, verify it offline, and record its hash.

Two safety rules:
- **Never pay twice.** Turn off the prover's automatic retry once a paid request has been sent, or
  make sure a retry reuses the same signed authorization, with the same nonce.
- If a session can't complete (for example, the server speaks a TLS version this TLSNotary build
  doesn't support), record `prove_status: "unprovable"` with the reason and carry on.

Publish the notary's public key. Run the sampled flow against the mocks. ⏸ Review.

**M5: Real adapters and the first mainnet run.** Write one adapter file per shortlisted service from
its listing and schema, each with recorded fixtures. A service is scored only on the families it
declares in `services.yaml`. Dry-run against the mainnet requirements to get per-service quotes and
the total. ⏸ I approve the amount and fund the buyer wallet. Then:
- Run split A with 2 repetitions and sampling on.
- Poll settlements and reconcile.
- Don't publish anything yet.

**M6: Scoring and analysis.** Port `analyze.py`. For each service and family, report:
- n, correct, wrong (with the `wrong_period` count), abstained and `no_answer`;
- paid but not delivered (a non-2xx response after payment);
- accuracy with a 95% bootstrap interval;
- cost per correct answer, median latency, and quoted against paid price.

The recommendation rule, fixed in `PROTOCOL.md` before the run: for each family, pick the service
with the lowest cost per correct answer among those with split-A accuracy of at least 95%. If none
qualifies, pick the most accurate. Confirm each family's pick and runner-up on split B (⏸ I approve
that smaller spend). Produce charts as SVG and PNG.

**M7: Anchor on Arc.** Write `contracts/src/ScoreAnchor.sol`, with no owner and no upgrade path:
`anchor(bytes32 root, string calldata uri)` emits
`Anchored(address indexed publisher, bytes32 indexed root, string uri, uint256 timestamp)`.
- The root is the sha256 of the published run file, canonicalized with RFC 8785 (JCS) and stripped of
  private fields. Document this.
- Test with `arc-forge` and deploy to testnet. ⏸ I approve the mainnet deploy.
- Anchor the run and record the transaction.

**M8: Publish.**
- ⏸ First, generate a private report for each provider: its numbers, and its wrong answers with our
  keys and evidence hashes. Then stop. I send the reports and wait for replies.
- `data/published/<run_id>/`: questions, keys, calls (no bodies), results, protocol, `freeze.json`,
  and the anchor transaction.
- `site/`: one page per family with the table, intervals, cost per correct answer, links to the Arc
  anchor transaction and the settlement transactions on explorer.arc.io, the method, the
  limitations, and how to dispute. Show the run date on every score.
- `api/` (Hono or Express), read-only over the published JSON, and free:
  - `GET /v1/tasks`
  - `GET /v1/scores?family=&split=`
  - `GET /v1/recommend?family=&max_price_usd=&min_accuracy=`: returns the service's resource URL and
    payment requirements, so an agent can pay it directly, plus links to the evidence.
  - `GET /v1/runs/:id`
- MCP server (`@modelcontextprotocol/sdk`, stdio and streamable HTTP) with the tools `list_tasks`,
  `get_scores` and `recommend_service`.
- Deploy wherever is simplest. No secrets are needed at runtime.

**M9: Outside agent and application material.**
- `examples/outside-agent/`: a README written for someone who isn't me.
  1. Install the Circle CLI, then create and fund your own Agent Wallet on Arc.
  2. Add our MCP server to Claude Code or Claude Desktop and ask a question.
  3. Let the agent call `recommend_service`, then pay that service with
     `circle services pay ... --max-amount <price>`.

  Include a script that does the same without an LLM. With the user's consent, record what happened
  in `docs/STRANGER_TEST.md`.
- `docs/DEMO.md`, the storyboard for the grant video:
  1. The problem in one sentence.
  2. A code tour: discovery, adapters, Gateway payment, checker, attestor, anchor.
  3. Live: a few questions run on mainnet, the settlements on explorer.arc.io, the scores updating.
  4. The outside agent paying the recommended service.
- `docs/APPLICATION_FACTS.md`, generated from the data: services scored, questions, calls, USDC
  spent, accuracy range, cost-per-correct-answer range, each family's pick, sampled proofs, the
  anchor transaction and links. Numbers only, no adjectives.
- The final README: what it is, what's live, how to reproduce it, what's real versus planned,
  limitations, license, and prior work (Fermata on Tempo and Stellar, the harness-lab study) with
  links.

## 6. Definition of done (before I apply)

- At least 5 services (target 10) scored on split A with 2 repetitions on Arc mainnet.
- Every paid call is in the ledger with its settlement status and transaction, and the ledger
  reconciles to within $0.001 of the Gateway balance change.
- Split-B confirmation done for each family's pick.
- About 1 in 10 paid calls notarized, or marked unprovable with a reason. Every presentation verifies
  offline.
- The run is anchored on Arc mainnet.
- The site, JSON, API and MCP server are live, and the outside-agent example works end to end on
  mainnet.
- The docs are complete, CI is green, and no secrets are anywhere in the git history.

## 7. Limitations to state, not hide

- Only structured numeric and date facts. Open-ended research is not covered.
- Each run is one day's snapshot. Services and prices change, so every score carries its run date.
- With 60 scoring and 40 confirmation questions across families, the intervals are wide.
- We run the notary. Independent notaries are planned.
- A provider might be able to tell notarized calls apart (by latency). The sample is committed in
  advance, and the latency difference is reported.
- Our data adapters could be wrong. They are public, and providers can dispute.

---

## Kickoff (paste into Claude Code)

```
Read BUILD_PROMPT.md completely before doing anything. Then:
1. Install Circle's skills: /plugin marketplace add circlefin/skills, then /plugin install circle-skills@circle.
2. Read https://docs.arc.io/llms.txt and https://developers.circle.com/llms.txt and check the facts in
   section 3. Write any differences to docs/PORTING_NOTES.md.
3. Clone github.com/bilgin-kocak/harness-lab and github.com/bilgin-kocak/fermata-stellar next to this
   repo, read only, for the code section 3 says to reuse.
4. Do milestone M0 only. Stop at its checkpoint and tell me what you did, what you verified, and what
   comes next.
Never spend mainnet funds, deploy to mainnet or publish results without my explicit approval in this chat.
```
