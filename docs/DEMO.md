# Demo storyboard

The storyboard for the grant video: about five minutes, four parts. Each shot says what is on
screen, what is said, and what must be true before it is recorded. Nothing here is filmed against
the sample or presented as live when it isn't.

**Before recording.** The split-A and split-B runs are done, reconciled, anchored on Arc mainnet
and published, and the site, API and MCP server are deployed (docs/RUNNING.md, steps 7 to 13). The
live calls in part 3 spend mainnet USDC, so they need their own approval in chat, with the
estimated total, like every other spend.

## 1. The problem, in one sentence (0:00–0:20)

> An agent paying for data per call can see that a service answered, but not whether the answer
> was right, so it picks by price or popularity, and neither tells it which service is correct.

On screen: the Agent Marketplace listing for one family's services, prices side by side. Then the
site's page for that family, with accuracy and cost per correct answer next to the price.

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
| Anchor | `contracts/src/ScoreAnchor.sol` and `buyer/src/anchor.ts:227` | The run file's SHA-256, in RFC 8785 form, emitted in an event on Arc mainnet. No owner, no upgrade path. |

## 3. Live on mainnet (2:20–3:50)

1. **A few calls, live.** In a terminal, the buyer runs three or four questions from outside the
   frozen set (built like the pilot's, so the benchmark is untouched) against two services, with
   `--k 1` so that each call is proved. The terminal shows each 402 price, the cap check, the
   payment and the verdict. Say plainly that these calls are a demonstration and are not part of
   the published scores.
2. **The settlements on explorer.arc.io.** The poller resolves each transfer to its batch
   settlement. Open the settlement transaction on explorer.arc.io, then one of the published run's
   settlement transactions from the site's family page, and the anchor transaction of the run.
3. **The scores updating.** Show what changes when a run is published: the family page before the
   split-B run is published (the pick's confirmation reads "pending"), then the publish step, then
   the same page and `/v1/recommend` with the confirmation filled in. Recorded during the real
   publish, not staged afterwards.

On screen throughout: the run date next to every score.

## 4. The outside agent pays the recommended service (3:50–4:50)

Follow `examples/outside-agent/README.md`, with a Circle Agent Wallet that is not ours:

1. Claude Code with the Fermata Verify MCP server added. Ask which service to use for one family
   at a price limit. The agent calls `recommend_service` and shows the pick, its accuracy, its cost
   per correct answer and the anchor transaction.
2. The agent runs `circle services inspect`, then `circle services pay ... --estimate`, then asks
   before paying with `--max-amount` set to the published price.
3. The paid response, and the payment on explorer.arc.io once its batch settles.
4. The same thing without an LLM: `node examples/outside-agent/pay-recommended.mjs ... --pay`.

If the wallet's owner agrees, what happened goes into `docs/STRANGER_TEST.md`.

## Close (4:50–5:00)

The limitations page on screen: one day's snapshot, structured facts only, wide intervals, we run
the notary. Then the repository and the site's address.
