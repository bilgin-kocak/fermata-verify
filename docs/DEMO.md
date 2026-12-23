# Demo storyboard

The storyboard for the grant video: about five minutes, four parts, all on **Arc testnet**. Each
shot says what is on screen, what is said, and what must be true before it is recorded. Nothing is
presented as more than it is: the sellers in the video are our test sellers on Arc testnet, and
scoring the real services on mainnet is the grant's first milestone.

**Before recording.** [RUN_WITH_CLAUDE.md](RUN_WITH_CLAUDE.md) has been followed on the recording
machine: `scripts/demo-testnet.sh` passed once, the site and API run locally on the published
testnet sample (`data/sample/`), and the MCP server is added to Claude Code. Nothing in the video
spends mainnet USDC. Record the screen with Cmd+Shift+5 and cut the wait for the settlement batch
in editing.

**The recorded video (2026-12-23).** It covers this storyboard in ten short chapters, about 4:15,
and its run is [`data/runs/testnet-demo-video-1/`](../data/runs/testnet-demo-video-1/): 30 calls to
our test sellers at 0.001 test USDC each, all settled in one Arc testnet transaction
(`0xaf87f975…6ef878`), the ledger reconciled with a difference of zero, 13 sampled calls proved, and
the run file anchored (`0x897a5d18…303bd`). It was recorded with `scripts/demo-testnet.sh --pause` at
commit `9e52321`. Every shot is a real recording of the code, a terminal or the Arc testnet
explorer; the 15 min 38 s wait for the Gateway batch is cut and part 3 plays at 2.5× speed, both
marked on screen. The discovery shot reads Circle's Arc mainnet catalog read only, with nothing paid,
and the agent shot reads the sample publication in `data/sample/` (run `testnet-m4-2`). The narration
is an AI clone of the author's own voice (ElevenLabs) reading the video's transcript, which lists
where each part is in the code.

## 1. The problem, in one sentence (0:00–0:20)

> An agent paying for data per call can see that a service answered, but not whether the answer
> was right, so it picks by price or popularity, and neither tells it which service is correct.

On screen: the services listed on Arc for one family, prices side by side
(`config/services.yaml`, from Circle's discovery API). Then the site's page for that family
(`http://localhost:8787`), with accuracy and cost per correct answer next to the price. Say that
the site shows the testnet sample, scored against our test sellers.

Say: we pay each service for questions whose answers we know, check every answer, and publish the
cost of a correct answer, with the Arc transaction of every payment.

## 2. Code tour (0:20–2:20)

One file per stop, opened at the line named. About 20 seconds each.

| Stop | File | What to show |
|---|---|---|
| Discovery | `buyer/src/discovery.ts:213` (`discover`) | Paging Circle's discovery API for Arc listings; `arcOptions` (line 259) keeps only the Arc payment option and reads its rail. The shortlist that came out of it: `config/services.yaml`. |
| Adapters | `buyer/src/adapters/fd-yield-curve.ts` | One service's request and how its answer is read from the response. Every service has one, and each is public, so a provider can check how we called it. |
| Gateway payment | `buyer/src/payer.ts:361` (`payOnce`) and `buyer/src/budget.ts` | The price is read from the 402 and checked against the per-call and per-run caps before anything is signed. One paid send; a paid call that fails is recorded, not retried. |
| Settlement | `buyer/src/settlement.ts:133` and `buyer/src/reconcile.ts:177` | Each Gateway transfer polled to its Arc settlement transaction; the ledger reconciled against the Gateway balance change, to within 0.001 USDC. |
| Checker | `bench/src/fermata_bench/checker.py:222` (`check`) | The answer parsed and compared with the hidden key within the family's tolerance; a right value for the wrong period is its own verdict. |
| Attestor | `buyer/src/seed.ts:43` (`sampled`), `attest/src/prove.rs:195`, `attest/src/verify.rs:112` | The sample is fixed by a seed committed before the run. A sampled call goes through TLSNotary, and its presentation verifies offline against the published notary key. We run the notary. |
| Anchor | `contracts/src/ScoreAnchor.sol` and `buyer/src/anchor.ts:227` | The run file's SHA-256, in RFC 8785 form, emitted in an event on Arc (testnet today; the same contract and tool on mainnet). No owner, no upgrade path. |

## 3. Live on Arc testnet (2:20–3:50)

One command, `scripts/demo-testnet.sh --pause`; Enter moves to the next part.

1. **The buyer and the sellers.** The buyer's Gateway balance on Arc testnet. Our notary and our
   HTTPS test sellers start; the sellers run Circle's `createGatewayMiddleware`.
2. **Paid calls.** 30 calls of 0.001 testnet USDC. For each: the price read from the 402, the
   caps checked, one signed Gateway payment. Point at two lines: a seller that fails after payment
   (HTTP 500, recorded, not retried), and a TLS 1.3-only seller whose sampled call is recorded
   `unprovable` with its reason. A sample fixed by a seed committed before the run is proved with
   TLSNotary.
3. **The settlement on Arc.** The poller follows each transfer to its batch settlement. Open the
   settlement transaction it prints on explorer.testnet.arc.io. (Cut the wait.)
4. **Reconciliation and scoring.** The ledger matches the Gateway balance change to the cent. The
   answers scored against the keys, with the `wrong_period` verdict from the seller that answers
   with the wrong period, and each call's proof status.
5. **The anchor.** The run file anchored on Arc testnet; open its transaction on
   explorer.testnet.arc.io and show the root matching `anchor verify`.

## 4. An agent asks which service to pay (3:50–4:50)

1. Claude Code with the Fermata Verify MCP server. Ask which service to use for `fed_funds` under
   0.01 USDC a call. The agent calls `recommend_service` and shows the pick, its accuracy, its cost
   per correct answer and the anchor transaction.
2. The same without an LLM: `node examples/outside-agent/pay-recommended.mjs --family fed_funds
   --address <wallet>`, which shows the recommendation and the `circle services pay ...
   --max-amount <price>` command it would run. Paying it needs a Circle Agent Wallet logged in on
   Arc testnet (`circle wallet login`, with your email); show the payment only if that is set up.
   Without the Circle CLI the script shows the recommendation, says the CLI is not installed and
   stops with nothing paid: that is enough for the video.
3. Say what the first milestone adds: the same flow against the real services on Arc mainnet.

## Close (4:50–5:00)

The limitations page on screen: one day's snapshot, structured facts only, wide intervals, we run
the notary. Then the roadmap: the first milestone is the paid run on Arc mainnet and the public
scorecard. Then the repository's address.
