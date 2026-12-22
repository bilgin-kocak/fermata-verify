# Methodology

How paid calls become a scorecard. The rules are fixed in [PROTOCOL.md](PROTOCOL.md), frozen
before any paid call. This page explains how the code applies them, and where.

## Questions and keys

`bench/src/fermata_bench/build.py` builds 100 questions and their keys from snapshots of SEC EDGAR
and FRED (with BLS for CPI). They fall into seven families, from 10-K revenue to the 10-year
Treasury yield. Each family's unit, tolerance and key source are in
[`config/protocol.json`](../config/protocol.json). There are 60 questions on split A, for scoring,
and 40 on split B, for confirmation.

The questions and keys stay private until the results are published. Their hashes are in
[`data/freeze.json`](../data/freeze.json), with the protocol, the shortlist, the checker and the
builder. `uv run fermata-bench verify-freeze` checks every frozen file.

## Calls

A run makes one call per service, per question in a family the service declares, per repetition
(2). `buyer/src/plan.ts` numbers the calls in a fixed order, and that number decides which calls
are sampled for a proof.

Before signing, the price in the 402 is checked against the per-call cap and the run cap. A request
is never sent again after its payment was signed and sent.

Latency runs from sending the paid request to the end of the response body. Every call is one line
in `data/runs/<run>/calls.jsonl`. The line holds the payment record and the hash of the body; the
body itself stays private.

## Scoring

`uv run fermata-bench score --run data/runs/<run>` runs the frozen checker
(`bench/src/fermata_bench/checker.py`) on every paid reply and writes `scored.jsonl`. The checker is
deterministic; no model grades anything. Its verdicts are `correct`, `wrong`, `abstained` and
`no_answer`, and a wrong answer that matches another period carries the `wrong_period` flag
(PROTOCOL.md, "Checker").

A call with no paid reply is `no_answer`. That covers a call refused by a cap, one that failed
before or after payment, and a reply the adapter could not read.

## Measures

`uv run fermata-bench analyze --run data/runs/<run>` (`bench/src/fermata_bench/analyze.py`)
reports, for each service and each family it declares:

- **n: the calls planned.** That is the family's questions on the run's split, times the
  repetitions. The analysis reads the questions file the run used, checked against the hash in the
  run's manifest. A planned call missing from the ledger stops the analysis, unless it is run with
  `--partial`; then the missing call counts as `no_answer`.
- **Counts:** correct, wrong (with the `wrong_period` count), abstained, and no_answer split by
  cause:

  | Cause | Meaning | Cost |
  |---|---|---|
  | `refused_by_cap` | quoted above a cap, never signed | none |
  | `failed_before_payment` | network error, 429, 5xx or an unreadable 402, after 4 attempts | none |
  | `signed_not_sent` | signed, but the run stopped before sending | only if the poller finds the transfer |
  | `paid_not_delivered` | paid, and the response was not 2xx | the price |
  | `paid_no_answer` | paid and delivered, but no ANSWER line, or a body the adapter could not read | the price |

- **Paid but not delivered:** the `paid_not_delivered` count above.
- **Accuracy: correct ÷ n.** The 95% interval is a percentile bootstrap over questions:
  1. Each question's score is the share of its repetitions that were correct.
  2. The questions are resampled with replacement 10,000 times, with Python's
     `random.Random(0)`, and each resample's mean is taken.
  3. The interval runs from the 2.5th to the 97.5th percentile of those means.

  This is harness-lab's `bootstrap_mean_diff`, and a test checks the port against its values. The
  interval is over questions, not calls, because two repetitions of one question are not
  independent. When every call in a cell is correct, or every call is wrong, the interval has zero
  width: the bootstrap can't show variation the sample doesn't have. With 6 questions in a macro
  family that is the usual case, so read those intervals as a floor on the uncertainty
  ([LIMITATIONS.md](LIMITATIONS.md)).
- **Cost and cost per correct answer.** Cost is the USDC charged for the family's calls, in exact
  decimals:
  - a paid call counts at its paid price, whether or not it was delivered;
  - a paid call whose settlement failed does not count;
  - a signed call whose transfer the poller found charged does count.

  Cost per correct answer is that cost ÷ correct calls. With no correct call it is undefined.
- **Latency and price:** the median latency of paid calls. Each service's price is reported as
  listed in `services.yaml`, as quoted in its 402s, and as paid, with a count of calls whose paid
  price differs from the quote.
- **Settlement:** the status of every paid call, from the poller's latest record.

## Recommendation

The rule (PROTOCOL.md, "Recommendation rule") is read from `protocol.json` and applied to the
split-A run only:

1. **Qualifying.** A service qualifies in a family when correct ÷ n is at least 0.95, compared as
   exact fractions.
2. **Ranking.** Qualifying services rank by cost per correct answer, then accuracy, then median
   latency, then service id. The other services follow, by accuracy, then cost per correct answer,
   then latency, then id. Costs are compared exactly, not as the rounded figures in the tables.
3. **Pick and runner-up.** The pick is rank 1. If no service qualifies, the pick is the most
   accurate service and the report says that none qualified. The runner-up is rank 2.

The report also compares the pick with the runner-up, question by question:

- the mean difference in accuracy, with the same bootstrap;
- wins, losses and ties;
- the exact two-sided sign test.

That comparison is descriptive. It never changes the pick.

## Confirmation on split B

The split-A analysis writes `analysis/confirmation-plan.json`. It lists the (service, family)
cells to run on split B: each family's pick and runner-up, on that family's split-B questions, ×
2 repetitions. It also gives an estimate at the highest price paid on split A. The spend needs
approval in chat, so the plan is dry-run first, and that dry run's figure is the one to approve.

`run.ts --plan` runs only those cells. A service that is the pick in one family is not asked about
the others. The run's manifest records the plan's hash and the run it came from.

```bash
pnpm -C buyer run run --dry-run --split B --plan ../data/runs/mainnet-a-1/analysis/confirmation-plan.json
```

```bash
uv run fermata-bench analyze --run data/runs/mainnet-a-1 --confirm data/runs/mainnet-b-1
```

The confirmation applies the same ranking to the split-B cells of the pick and the runner-up. The
pick is **confirmed** if it still ranks first, and **not confirmed** otherwise. A pick that is not
confirmed is reported as such and is never swapped without a new run. In a family with no
runner-up, the ranking compares nothing: the pick is confirmed by the rule's letter, and the report
says so next to its split-B results.

## Proofs and timing

Call n is sampled when the first 4 bytes of `sha256(seed || n)` are a multiple of 10. The seed's
hash was committed in `protocol.json` before any paid call. A sampled call is sent through TLSNotary (`attest/`).
Its presentation is stored privately and verified offline against our notary's key
([`data/notary.json`](../data/notary.json)); only its hash is published.

For each service, the analysis reports how many calls were sampled, their proof status (`proved`,
`unprovable` with its reason in the ledger, or `not_attempted`), and how many presentation hashes
were recorded.

It also compares paid calls that were sampled with those that were not: the median latency (as
PROTOCOL.md asks) and the number correct. A sampled call runs over the prover's MPC-TLS connection,
which can be slower; latency is measured the same way on both. The comparison is there because a
provider might tell sampled calls apart.

## Reconciliation

`run.ts reconcile` compares the ledger with the change in the buyer's Gateway and wallet balances.
The analysis summarizes it for each rail. The ledger passes when it is within $0.001 of the balance
change and no payment is still open.

## What the analysis writes

`data/runs/<run>/analysis/`:

- `analysis.json`: every measure above, the rule as applied, and the method's parameters;
- `tables.md`: one table per family with the pick and runner-up, then reconciliation, proofs and
  timing, and prices;
- `charts/<family>.svg` and `.png`: accuracy with its 95% interval, and cost per correct answer.
  The pick is orange and the runner-up dark grey;
- `confirmation-plan.json`, for a split-A run.

Running it again gives the same bytes: the files carry no dates. A sample from a testnet run
against our mock sellers is in [`data/runs/testnet-m4-2/analysis/`](../data/runs/testnet-m4-2/analysis/).
The mock services there are test sellers, not providers.

## Where the code comes from

The bootstrap, the sign test, the per-configuration table, cost per correct answer and the chart
style come from harness-lab at commit `cf1c7da5` (MIT), named in each file's header. The changes
are listed in the header of `analyze.py`.
