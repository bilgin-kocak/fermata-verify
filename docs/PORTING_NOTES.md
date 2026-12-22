# Porting notes

Where the facts in section 3 of `BUILD_PROMPT.md` differ from the current docs, from the published
SDK, or from the reference repos. When they differ, the code follows the docs, and the difference
is recorded here.

**Checked on 2026-12-21** against:

- https://docs.arc.io/llms.txt and the pages it links: connect-to-arc, rpc-endpoints,
  contract-addresses, install-arc-foundry, evm-differences, gas-and-fees.
- https://developers.circle.com/llms.txt and the pages it links: the Discovery API page and its
  OpenAPI spec, the Gateway Nanopayments SDK reference, the buyer and seller quickstarts, x402 buyer
  integration, seller reconciliation, the Gateway supported blockchains, the Circle CLI and its
  command reference, Agent Wallet supported blockchains, and "What is x402?".
- The published npm packages `@circle-fin/x402-batching@4.0.0` and `@x402/core@2.34.0`. The tarballs
  were unpacked and read, not run.
- One free, unauthenticated Discovery API request:
  `GET /v2/x402/discovery/resources?network=eip155:5042&limit=2`.
- The reference repos, cloned read-only next to this repo: harness-lab at `cf1c7da5`, fermata-stellar
  at `c5d99a52`.

**Added in M1 (2026-12-22)**, from running discovery: the 14 Discovery searches (free) and unpaid
402 probes of the 45 relevant listings. Rows 21 to 27.

**Added in M2 (2026-12-22)**, from building the questions: the FRED, BLS and SEC sources and the
AIsa study's builder. Rows 28 to 37.

**Added in M3 (2026-12-22)**, from building the buyer against the SDK and Circle's testnet
facilitator, then from running the mock sellers on Arc testnet: rows 38 to 45, and rows 12
and 43 resolved.

## 1. Differences that change what we do

| # | Topic | BUILD_PROMPT.md §3 says | Docs / SDK say | What we do |
|---|-------|-------------------------|----------------|------------|
| 1 | SDK default RPC for `arcTestnet` | (not stated) | The `CHAIN_CONFIGS.arcTestnet.rpcUrl` in SDK 4.0.0 is `https://rpc.testnet.arc.network`. The Arc docs list `https://rpc.testnet.arc.io`. Mainnet matches: `https://rpc.mainnet.arc.io`. | Always pass `rpcUrl` from the Arc docs. Don't rely on the SDK default. |
| 2 | Arc mainnet chain name in the SDK | "Find it in `CHAIN_CONFIGS`" | `arc` (`CHAIN_CONFIGS.arc`, chain id 5042, Gateway domain 26). Testnet is `arcTestnet`, also domain 26. | Use `arc` / `arcTestnet`. |
| 3 | Circle CLI mainnet chain name | "Find it in the supported-blockchains list" | `ARC`. Testnet is `ARC-TESTNET`. | Use `ARC` / `ARC-TESTNET`. |
| 4 | `circle wallet create --output json` | Creates the wallet | Without `--testnet` it creates a **mainnet** wallet. It also takes `--idempotency-key`. Each user can have at most 5 agent wallets, and they can't be deleted. | For testnet, run `circle wallet create --type agent --testnet --idempotency-key <k> --output json`. |
| 5 | `circle wallet fund ...` | (args not given) | On testnet, leave out `--method` and `--amount`: the command draws from the Circle faucet. On mainnet, `--amount` and `--method crypto\|fiat` are required. | Document both in the outside-agent README (M9). |
| 6 | `circle gateway deposit` | `--amount 10 ... --method direct` | Matches. The minimum deposit is 0.5 USDC. `--method` (`direct` or `eco`) is required for agent wallets. | Use `--method direct` on Arc. |
| 7 | `circle services pay` | `--max-amount`, `-X`, `--output json` | Matches. It also has `--estimate` (shows the payment requirements without paying), `-d/--data`, `-H/--header`, `-q`, and `--timeout` (default 30 s). Failed payments write debug logs to `~/.circle-cli/payments/`. | The outside agent runs `--estimate` before it pays. |
| 8 | `GatewayClient.pay(url, init)` | `init` is fetch options | In 4.0.0 the options are typed `{ method?: 'GET'\|'POST'\|'PUT'\|'DELETE', body?: unknown, headers? }`, not `RequestInit`. A non-string body is JSON-stringified, and `Content-Type: application/json` is always sent unless overridden. No `PATCH`. | Adapters return `{url, method, headers, body}` in that shape. |
| 9 | Paid-call failure inside `pay()` | (not stated) | `pay()` sends the request unpaid first. A non-402 2xx comes back as `amount: 0n, transaction: ""`, so the call was free. A non-402 non-2xx throws `Request failed with status N` before any signature: safe to retry. After signing, a non-2xx paid response throws `Payment failed: ...`. | Record "Request failed" as pre-payment (retryable) and "Payment failed" as a failed paid call (never retried). Treat a free 2xx as `paid_usd: 0`. |
| 10 | Automatic re-payment inside `pay()` | "Never resend after payment" | `pay()` loops. It signs a **new** authorization (new nonce) and resends only when an `onPaymentResponse` hook returns `{ recovered: true }` on the first attempt. | Never register a recovering `onPaymentResponse` hook. M3 does not use `pay()` at all (row 38). Its tests assert one paid send per call, even when the connection drops after sending. |
| 11 | Price cap | "`pay()` has no cap; enforce ours first" | Confirmed: no cap. `pay()` does its own 402 request, so checking the price with `supports()` first is not atomic: the price can change in between. The `BatchEvmScheme` in 4.0.0 has an `onBeforePaymentCreation` hook that can return `{ abort: true }`. | The hook runs inside `BatchEvmScheme.createPaymentPayload`, before the nonce is drawn and before signing, and `pay()` calls that method. But `GatewayClient` keeps its scheme in a TypeScript-`private` field. Plan for M3: our own small pay flow (`fetch` → read `PAYMENT-REQUIRED` → cap check → `BatchEvmScheme.createPaymentPayload` → one paid `fetch`). That flow is atomic, never re-sends, and is also the flow M4 needs. |
| 12 | Meaning of `transaction` from `pay()` | Undocumented; find out | The SDK code takes it from `settleResponse.transaction` in the base64-JSON `PAYMENT-RESPONSE` header, or `""` when the header is missing. The `.d.ts` comment says "Transaction hash from settlement". Circle's seller reconciliation example stores it as `txHash`, but then looks the payment up by its EIP-3009 nonce with `searchTransfers({ nonce })`. Batched settlement can't have an onchain hash when the response is sent, so this is probably a Gateway transfer id. | **Resolved on Arc testnet (2026-12-22): it is the Gateway transfer id, a UUID, not a transaction hash.** In run `testnet-m3-1`, `GET /v1/x402/transfers/{transaction}` returned the matching transfer for all 48 calls, and a search by payer and nonce found the same transfer. The onchain hash comes later, as the transfer's `txHash`, once its batch settles. The ledger keeps `transaction` raw and records the hash as `settlement_tx`. The nonce is read from the signed payload. |
| 13 | `searchTransfers(...)` | `{from, to, nonce, network, status, ...}` | It also takes `token`, `startDate`, `endDate`, `pageSize`, `pageAfter` and `pageBefore`. A `status` filter requires `from`, `to` or `nonce`. `network` defaults to the client's chain. Pagination uses cursors. | The poller searches by payer and nonce, which matches one transfer, so it does not page (row 42). |
| 14 | Discovery `network` filter | Page through `network=eip155:5042` | A listing matches if *any* of its `accepts[]` is on Arc. The sample listings also accept Base and Solana. In the sample, the Arc entry has `extra.name: "USDC"`: that is vanilla `exact` (an onchain EIP-3009 transfer), not Gateway (`extra.name: "GatewayWalletBatched"`). | Keep only the `eip155:5042` entry of each listing, and classify its rail by `extra.name`. See open question A. |
| 15 | Discovery item shape | `{x402Version, items, pagination}` | Matches. `supportsVanillax402`, `supportsCircleGateway` and `siwx` sit under `item.metadata`, not at the top level. `amount` is in atomic units (6 decimals); x402 v1 used `maxAmountRequired`. `type` is `http` or `mcp`. Responses support gzip. On 2026-12-21, `network=eip155:5042` reported `total: 3167`. | Read the flags from `metadata`. Send `siwx=false` (the docs recommend it for automation). Handle both `amount` and `maxAmountRequired`. |
| 16 | x402 payment headers (for M4 redaction) | "`X-PAYMENT` in v1, `PAYMENT-SIGNATURE` in v2 (check the spec)" | Confirmed in Circle's x402 page and in `@x402/core@2.34.0`. v2: `PAYMENT-REQUIRED` (server→client), `PAYMENT-SIGNATURE` (client→server), `PAYMENT-RESPONSE`. v1: `X-PAYMENT` and `X-PAYMENT-RESPONSE`. The SDK sends `Payment-Signature` (header names are case-insensitive). | Add `payment-signature` and `x-payment` to the attestor's redacted headers. |
| 17 | Gateway authorization lifetime | (not stated) | Gateway rejects an authorization whose validity window is under 3 days (`authorization_validity_too_short`). `GatewayEvmScheme` sets `maxTimeoutSeconds` to 604900. | When M4 builds the payment header by hand, use the SDK's `BatchEvmScheme.createPaymentPayload` so the window is right. |
| 18 | USDC decimals | (not stated) | Native USDC (the gas token) has **18** decimals. The ERC-20 interface at `0x3600…0000` has **6**. | All amounts use the ERC-20 interface and 6 decimals. Never mix in native balances. |
| 19 | Arc Foundry | `arc-forge`, `arc-cast`, `arc-anvil` | Matches. There is no installer: download the release tarball from `github.com/circlefin/arc-foundry/releases` and rename `forge`, `cast` and `anvil` to the `arc-` names. | CI for `contracts/` (M7) installs it that way. |
| 20 | Arc gas and RPC | (not stated) | `maxFeePerGas` must be at least 20 gwei. `eth_getLogs` is limited to 10,000 blocks (error `-32012`). The load-balanced primary RPC can return `-32014` near the head: retry after a short backoff. | Matters for anchoring (M7) and for any log reads. |
| 21 | `GatewayClient.supports(url)` | "Read the 402 requirements (`supports(url)`)" | In 4.0.0 `GatewayClient` needs a private key to construct. `supports()` then always sends a plain `GET` with no body, reads only the v2 `PAYMENT-REQUIRED` header, and reports only Gateway options. Most of the relevant answer endpoints are `POST`, and 9 relevant listings are vanilla-only. | Discovery uses its own unpaid probe (`buyer/src/probe.ts`): the listing's own method, a body shaped from its input schema, v1 and v2 parsing, both rails. Gateway options are still recognised with the SDK's `supportsBatching`. No key is loaded anywhere in discovery. |
| 22 | Response header size | (not stated) | Orthogonal's `anyapi` endpoints send a `PAYMENT-REQUIRED` header of about 15.3 KB. With its other headers that passes Node's default 16 KiB header limit, so `fetch` fails with `UND_ERR_HEADERS_OVERFLOW` before any payment. `curl` reads the same 402 fine. | `pnpm -C buyer discover` runs Node with `--max-http-header-size=65536`. **M3 needs the same flag**, since `GatewayClient.pay()` and our own pay flow both use `fetch`. |
| 23 | Telling the rails apart | (not stated) | On Arc both rails use `scheme: "exact"`. Gateway options carry `extra.name: "GatewayWalletBatched"`, `extra.version` and `extra.verifyingContract`; vanilla ones carry the token's EIP-712 name (`"USDC"`). Some sellers write `verifyingContract` in lower case. | An option is `gateway` only if `supportsBatching` accepts it and its `verifyingContract` equals this network's GatewayWallet, compared case-insensitively. Any other batched option is `other`, never `vanilla`. |
| 24 | Discovery and the User-Agent | "No key needed" | Matches: no key. Cloudflare in front of `api.circle.com` refuses Python's default `urllib` agent with 403 (error 1010). curl's agent and Node's `fetch` pass. | Send a generic agent, `x402-discovery-client/0.1` (override with `DISCOVERY_USER_AGENT`). It names neither the project nor its operator. |
| 25 | Catalog contents | 13 queries plus `FINANCIAL_ANALYSIS` | On 2026-12-22 the 14 searches return 1,802 unique listings (by method and URL) from 11 providers. Orthogonal (943) and AIsa (612) are resellers in front of other APIs, such as Financial Datasets, Tavily and Perplexity. `query=10-k` matches nothing; `query=search` matches 1,437 listings. Provider categories include `DATA_ENRICHMENT`, `INFERENCE`, `MAPS_WEATHER` and `COMMUNICATION`, which the docs' enum leaves out. 1,515 listings give no input schema. Arc rails: 1,590 Gateway only, 210 vanilla only, 2 both. | Keep the provider and the underlying website (CSV `website`) apart when we score: two Orthogonal endpoints can be two different sources. |
| 26 | Sellers that check the body first | (not stated) | Some sellers validate the request body before the payment check: BlockRun answers `400` to an empty `{}`. Some prices depend on the body: BlockRun's 402 asks $0.015772 for the first model in its enum, where the listing says $0.003 (its cheapest model). | Probes send a body built from the input schema's required fields. The M3 dry-run must quote each call with its real request body, never the listing price. |
| 27 | Input schemas in the 402 | (not stated) | Orthogonal's v2 `PAYMENT-REQUIRED` puts the input schema in each `accepts[].outputSchema.input`, which the catalog leaves out. For `financial-datasets/financials/income-statements` the query parameters are `ticker`, `period` (required), `limit`, `cik` and `cursor`. | M2 adapters can take parameters from there or from the provider's `openapi_url`. Probes do not store the 402 beyond the payment options. |
| 28 | FRED and the User-Agent | (not stated) | On 2026-12-22, `fredgraph.csv` held connections from some descriptive agents (`research-data-client/0.1`, `data-client/0.1`) for 30 s and closed them with no reply. It answered at once to curl's and urllib's default agents. | `bench` sends urllib's default agent to FRED and BLS. Neither asks for contact details. |
| 29 | BLS API quota | "the BLS API series `CUUR0000SA0`, cross-checked against FRED `CPIAUCNS`" | The anonymous BLS API answered `REQUEST_NOT_PROCESSED` (daily threshold reached) to the first request from this environment, whose egress address is shared. The AIsa study ran into the same. | As in the study: FRED's `CPIAUCNS` mirror of the same BLS index, named in each CPI key's `source` and in `build.json`. When BLS answers, the build compares every month and stops on any difference. |
| 30 | October 2025 CPI | (not stated) | BLS published no CPI-U for October 2025: FRED's `CPIAUCNS` has an empty value for that month. | The 12-month changes for October 2025 and October 2026 can't be computed, so they are never asked. The builder skips months without an index or a prior-year index. |
| 31 | "As first reported" | `build_questions.py`: 10-K figures as first reported | The study takes each revenue tag's earliest 10-K value, then the largest across tags. That can pick a later restatement filed under another tag over the figure the first 10-K reported. | Take the earliest 10-K that reports the period (by filing date, then accession), then the largest revenue tag within that one filing. A figure counts only if that filing is the fiscal year's own original 10-K in the EDGAR submissions list (same accession and filing date). A fixture test covers the restatement case. |
| 32 | The seed | "Use a new `SEED`" | The study's seed is a public integer, so anyone could redraw its questions from public sources before the run. | A secret 32-byte seed, committed as `sha256(seed)` in `docs/PROTOCOL.md` and `config/protocol.json`. One seed draws the questions (domain-separated) and decides the sample (fermata-stellar's rule, which matches its 14 test vectors). The questions and keys stay in `data/private/` until publication, and `data/freeze.json` commits to their hashes. |
| 33 | What to exclude | "every (series, period) and (company, fiscal year) pair in the study's `questions.json`" | The study's `practice.json` key is public in the same repository. | Its 3 pairs are excluded too: 26 series pairs and 25 company pairs in total, vendored in `bench/src/fermata_bench/study_pairs.json`. A company pair is excluded from all three 10-K families, because the study's key also names the filing. |
| 34 | 10-K filings list | "the EDGAR submissions API" | `filings.recent` holds at least one year or 1,000 filings. A large filer's older 10-Ks are in the `filings.files` pages. | Also fetch the pages whose `filingTo` is on or after 2018-06-01. Only original `10-K` forms count, and a report date with two of them is left out. |
| 35 | Companies | The study's 26 | 60 questions in the 10-K families, with one company per family and no (company, fiscal year) pair used twice, need more companies than that. | 45 companies: the study's 26 plus 19 of the same kind (`sources.py`). At fetch, each CIK is checked against SEC's `company_tickers.json`. |
| 36 | `SEC_USER_AGENT` | "Send a descriptive `SEC_USER_AGENT` with a contact email" | In a cloud session an environment variable reaches only sessions started after it is set, and a privacy guard stops the agent writing the operator's address itself. | The operator saved the same value as a network secret for `data.sec.gov` and `www.sec.gov`, and the proxy sets the `User-Agent` header on those requests. `fetch --sec-agent-from-network-secret` sends a placeholder that the proxy replaces, so the address never enters the container. The snapshot manifest records which way the header was set. Run locally, the fetcher reads `SEC_USER_AGENT` from the environment or `.env`. |
| 37 | EDGAR's two lists of 10-Ks | (not stated) | For Salesforce's fiscal year ended 31 January 2021, the submissions list gives accession `0001108524-22-000008` (filed 2021-03-17), while the XBRL company facts give `0001108524-21-000014` for the same filing date. It is the only one of 359 10-K rows since 2019 whose accession year differs from its filing year. | The builder uses a 10-K only when both sources agree on its accession number and filing date, so this fiscal year is left out of all three 10-K families. |
| 38 | Our pay flow or `GatewayClient.pay()` | Lists `pay(url, init)`, and as the lower level `BatchEvmScheme`, `CompositeEvmScheme` and `registerBatchScheme` | In 4.0.0, `pay()` reads only the v2 `PAYMENT-REQUIRED` header and only Gateway options, so it cannot pay the shortlist's vanilla service. It has no timeout. After a paid request fails it throws without the status, the body or the seller's settlement report, so the ledger could not say whether money moved. Rows 10 and 11 cover its retry and its missing cap. | `buyer/src/payer.ts` pays with the SDK's own schemes: `registerBatchScheme` with `ExactEvmScheme` as the fallback for vanilla, in a new `x402Client` per call. Its spend controls allow only Arc USDC up to `MAX_PRICE_USD`. Its `onBeforePaymentCreation` hook aborts unless the amount is exactly the one the run reserved under its caps. One paid `fetch`, with a timeout. `GatewayClient` is used for `deposit`. Open question C is closed. |
| 39 | How long a signed payment stays valid | (not stated) | `BatchEvmScheme` sets `validBefore` to now + max(`maxTimeoutSeconds`, 7 days). The testnet facilitator's `/v1/x402/supported` gives `minValiditySeconds: 604800` for Arc testnet. | A signed authorization can be settled for 7 days, so it is never resent, and a crash must not lead to signing the call again. Before the paid request goes out, the runner journals it in `data/private/runs/<id>/inflight.jsonl`. On resume, a journaled call with no ledger line is recorded as paid, with its outcome unknown, and is not called again. |
| 40 | When the seller settles | (not stated) | `createGatewayMiddleware` verifies the payment, **settles it**, then calls the route handler. A failed settlement answers 402 with a `PAYMENT-RESPONSE` of `success: false`. A handler error after that is a paid call that failed. | The ledger counts a call as paid unless the seller reports `success: false` with any reason other than `settlement_pending`, or answers 402 without a report. The `fails-after-payment` mock is this case: a 500 after settlement, recorded as paid and failed, not retried. On testnet its 12 payments all completed. Latency includes the seller's verify and settle calls to the facilitator: 0.14 to 0.51 s a call on testnet, with the mocks on the same machine as the buyer. |
| 41 | x402 version | (not stated; M4 names the v1 `X-PAYMENT` and v2 `PAYMENT-SIGNATURE` headers) | All 9 shortlisted services answer x402 v2, with requirements in the `PAYMENT-REQUIRED` header (M1 probes). | The buyer pays v2 only. A v1 seller gets a "no usable option" record before anything is signed. |
| 42 | Transfer and balance lookups | `getTransferById` or `searchTransfers` | These are plain `GET /v1/x402/transfers/{id}` and `GET /v1/x402/transfers?from=&nonce=&network=` on the Gateway API, and balances are `POST /v1/balances`. The SDK sends no credentials for any of them. | The poller and the reconciliation call these endpoints directly, so they need no key. A transfer is looked up by id when `transaction` is one, otherwise by payer and nonce. A nonce matches one transfer, so no paging is needed. |
| 43 | Gateway balance fields | (not stated) | On 2026-12-22 the testnet `POST /v1/balances` answered `{balance, pendingBatch}`. The SDK's `getBalances` reads `balance`, `withdrawing` and `withdrawable`, and ignores `pendingBatch`. | **Seen on testnet:** `pendingBatch` is money still on its way to a **recipient**. After run `testnet-m3-2`, the seller showed `pendingBatch` 0.004 while its 4 transfers were `received`, and the buyer's stayed 0. The payer's `balance` drops at settlement, before batching: 0.952 to 0.948 within a second of the 4 calls. So the Gateway reconciliation balances as soon as the calls are made, and open transfers do not change it. The reconciliation uses the SDK's total (`balance` + `withdrawing`) and records `pendingBatch` and the raw entry as well. |
| 44 | Seed for mock runs | (not stated) | Whether call n is sampled depends only on the seed and n. A mock run's ledger, with the benchmark's seed, would show which call numbers of the real run are sampled. | Every mock run makes its own random seed in `data/private/runs/<id>/seed.hex`, and its manifest commits to that seed. The benchmark's seed is used only for the real run. |
| 45 | When batches settle onchain | (not stated) | Seen on Arc testnet on 2026-12-22. Run `testnet-m3-1`'s 48 transfers went `received` → `batched` → `completed` in one GatewayWallet transaction, about 2.4 minutes after the calls. Run `testnet-m3-2`'s 4 transfers, made a minute after that batch, stayed `received` for 15 minutes, then went `batched` and `completed` 3 seconds apart, in another single transaction. A 10-second poll never saw `confirmed`. Two batches can't show whether batching runs on a timer or on volume. | The poller is resumable and can run for as long as needed (`run.ts poll`). Because the payer is charged at settlement (row 43), the Gateway reconciliation does not wait for batches. A run's closing balance is the opening balance of the next run by the same buyer, if there is one, so a later run's spending is never charged to an earlier one. |

## 2. Facts confirmed with no difference

- Arc mainnet chain id `5042` (`eip155:5042`), testnet `5042002` (`eip155:5042002`). Gas is paid in
  USDC.
- Explorers: `https://explorer.arc.io` and `https://explorer.testnet.arc.io`.
- USDC `0x3600000000000000000000000000000000000000` on mainnet and testnet. This is also the value in
  the SDK's `CHAIN_CONFIGS`.
- GatewayWallet: mainnet `0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE`, testnet
  `0x0077777d7EBA4688BDeF3E311b846F25870A19B9`. These are also the values in the SDK. Gateway domain
  26.
- ERC-8004 on mainnet: Identity `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`, Reputation
  `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`, Validation
  `0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58`. Testnet (stretch only): Identity
  `0x8004A818BFB912233c491871b3d84c89A494BD9e`, Reputation
  `0x8004B663056A597Dffe9eCcC1965A193B7388713`, Validation
  `0x8004Cb1BF31DAf7788923b405b754f57acEB4272`.
- Discovery endpoint `GET https://api.circle.com/v2/x402/discovery/resources`, no key. Every listed
  parameter exists: `limit` has a maximum of 200 and a default of 50, and pages are fetched by
  `offset`. The categories include `FINANCIAL_ANALYSIS`.
- `GatewayClient` constructor `{ chain, privateKey, rpcUrl? }`. `deposit(amount)`, `getBalances()`,
  `supports(url)` returning `{ supported, requirements?, error? }`, and `getTransferById(id)` with
  status `received | batched | confirmed | completed | failed` and a nullable `txHash`.
- `BatchEvmScheme(signer)`, `CompositeEvmScheme(batch, fallback)`, which routes on
  `extra.name === "GatewayWalletBatched"`, and `registerBatchScheme(client, { signer, fallbackScheme })`.
- Seller install `@circle-fin/x402-batching @x402/core @x402/evm viem express`,
  `createGatewayMiddleware({ sellerAddress, networks, facilitatorUrl, description })`, testnet
  facilitator `https://gateway-api-testnet.circle.com`, networks `["eip155:5042002"]`.
  `circlefin/arc-nanopayments` exists.
- Circle CLI: `npm install -g @circle-fin/cli`, `circle wallet login <email> --testnet`, and
  `circle wallet list --type agent --chain ARC-TESTNET`. Login can also run in two steps for
  scripts: `--init`, then `--request <id> --otp <code>`.
- The skills install commands match the docs' agent instructions.

## 3. Reference code (read-only clones)

- **Licenses.** harness-lab is **MIT** and fermata-stellar is Apache-2.0. This repo is Apache-2.0.
  Code copied from harness-lab keeps its MIT copyright notice in the file header, next to the
  source repo and commit.
- **harness-lab study** (`studies/2026-11-28-aisa-cost-per-verified-answer`, commit `cf1c7da5`):
  - Its splits are named `search` and `holdout` (25 and 23 of 48 questions). Here they are `A` and
    `B`.
  - The mortgage family is called `mortgage_rate` there and `mortgage_30y` here. The M2 exclusion of
    (series, period) pairs maps one to the other. The other family names match: `tenk_revenue`,
    `tenk_net_income`, `cpi_12m`, `treasury_10y`, `fed_funds`.
  - CPI: the study asks the BLS API (`CUUR0000SA0`) first and fails if FRED `CPIAUCNS` disagrees.
    If BLS refuses, it uses the FRED mirror alone. So the cross-check happens only when BLS answers.
    M2 keeps that rule and records which source was used.
  - `verify.py` matches §3: the last `ANSWER:` line counts, the verdicts are `correct`, `wrong`,
    `abstained` and `no_answer`, and tolerances are `abs` or `rel`. One extra rule is in the code and
    documented there: for USD-millions questions, a bare number of 10 million or more is read as
    dollars.
  - `freeze.json` records sha256 hashes, the selection rule, the repetitions, the cap, the seed and
    amendments.
- **fermata-stellar** (commit `c5d99a52`):
  - `apps/attestor` is its own Cargo workspace: edition 2024, toolchain 1.95.0, `tlsn` pinned at
    rev `47aee45b53e06648c1b2ad3689b367b8c923fdec` (TLSNotary v0.1.0-alpha.15, git only).
  - The subcommands `notary`, `prove`, `verify`, `serve` and `hashes` are confirmed.
    `REDACTED_HEADERS` in `src/prove.rs` is `authorization`, `cookie`, `proxy-authorization`.
  - Stellar-specific pieces to drop in M4: `stellar-xdr`, `src/chain.rs`, the escrow and session
    binding, and the Ed25519 verdict in the `fermata-verdict` crate.
  - The sampling rule is in `crates/fermata-verdict/src/session.rs::sampled`, not in
    `apps/attestor`. With k ≤ 1 every call is sampled. Otherwise call n is sampled when
    `u32_be(sha256(seed ‖ u32_be(n))[0..4]) % k == 0`, where the seed is 32 bytes. M4 copies this
    exactly, with its test vectors. M2 implemented it in Python (`bench/src/fermata_bench/seed.py`),
    and it agrees with all 14 vectors in `test-vectors/session-v1.json`.

## 4. Open questions

- **A. Gateway or vanilla x402 on Arc.** Some Arc listings accept only vanilla `exact` on
  `eip155:5042`, and those payments are onchain EIP-3009 transfers from the buyer's wallet, not
  Gateway. For those services the buyer needs `ExactEvmScheme` (through `CompositeEvmScheme`). Their
  spend then reconciles against the wallet's USDC balance and the Arc transfer logs, not the
  Gateway balance. M1 count, over the 45 relevant listings: 36 Gateway only (18 answer, 18 data)
  and 9 vanilla only (2 answer, 7 data: SqueezeOS, LoneStarOracle, anchor-x402). The only listing
  for `mortgage_30y` is vanilla (SqueezeOS FRED). The shortlist (`config/services.yaml`) keeps it,
  so **M3 needs both rails**: 8 services on Gateway and 1 on vanilla.
- **B. What `transaction` from `pay()` is.** Closed in M3: the Gateway transfer id (row 12).
- **C. Our pay flow or `GatewayClient.pay()`.** Closed in M3: our own flow on the SDK's schemes
  (row 38).
