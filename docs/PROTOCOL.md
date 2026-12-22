# Protocol: which data service gives a correct answer, and what does each correct answer cost?

Written on 22 December 2026, before any paid call. `data/freeze.json` holds the SHA-256 of this
file, the parameters in `config/protocol.json`, the shortlist in `config/services.yaml`, the
checker, the question builder, the hidden questions and the hidden keys. The protocol follows the
AIsa study in harness-lab (`studies/2026-11-28-aisa-cost-per-verified-answer`): rules fixed before
running, hidden keys, a deterministic checker, and held-out confirmation.

## Question

An agent needs exact facts: a company's revenue as first reported in its 10-K, the filing date of
a 10-K, a CPI 12-month change, a mortgage rate, a Treasury yield, the effective federal funds
rate. Several services on Circle's Agent Marketplace sell such facts per call, paid in USDC on
Arc. For each kind of fact, which service gives correct answers, and at what cost per correct
answer?

## Seed commitment

One secret 32-byte seed draws the questions and decides which calls are sampled for proofs. It
stays in `data/private/seed.hex` until the results are published, then is published with them.

```
sha256(seed) = 52ff84cf6231baea7dc44606f7b9852b918699e3a8daac931c37c44a222c84c9
```

The questions use `random.Random` seeded with `sha256("fermata-verify/questions/v1\0" || seed)`,
read as a big-endian integer. Sampling uses the seed directly (below). Once the seed is published,
anyone can check this commitment, redraw the questions from the source snapshot and recompute the
sample.

## Questions

100 questions about dates and fiscal years from **1 January 2019 to 30 November 2026**, drawn by
`bench/src/fermata_bench/build.py` from the publisher of each number. The keys are fetched
directly from those publishers, never through a service being scored.

| Family | Questions | What is asked | Key source | Correct if |
|---|---|---|---|---|
| `tenk_revenue` | 20 | Total revenue for a fiscal year, in USD millions | SEC XBRL companyfacts, as first reported | within ±0.5% |
| `tenk_net_income` | 20 | Net income attributable to shareholders for a fiscal year, in USD millions | SEC XBRL companyfacts (`us-gaap:NetIncomeLoss`), as first reported | within ±0.5% |
| `tenk_filing` | 20 | The filing date (10) or the accession number (10) of the 10-K for a fiscal year | EDGAR submissions API | equal after normalization |
| `cpi_12m` | 10 | CPI-U all items, not seasonally adjusted, 12-month change for a month | BLS `CUUR0000SA0` (or FRED's `CPIAUCNS` mirror of it, below) | within ±0.05 pt: exact at one decimal |
| `mortgage_30y` | 10 | Freddie Mac PMMS 30-year fixed rate for a weekly release date | FRED `MORTGAGE30US` | within ±0.005 pt: exact at two decimals |
| `treasury_10y` | 10 | 10-year Treasury constant-maturity yield (H.15) on a day | FRED `DGS10` | within ±0.015 pt |
| `fed_funds` | 10 | Monthly average effective federal funds rate | FRED `FEDFUNDS` | within ±0.005 pt: exact at two decimals |

How they are drawn:

- **Macro families.** The window is cut into 10 equal slices, and one eligible date or month is
  drawn from each, so the years are covered.
- **CPI.** The 12-month change is computed from the index and rounded half up to one decimal.
  Months whose unrounded change lies within 0.005 of a rounding boundary are left out. BLS
  published no CPI for October 2025, so neither October 2025 nor October 2026 can be asked. The
  build reads the BLS API first and stops if BLS and FRED disagree on any month. When the BLS API
  refuses (its anonymous daily quota), the build uses FRED's `CPIAUCNS`, which mirrors the same
  BLS index. The key's `source` says which one was used.
- **10-K families.** 45 large US companies with one unambiguous total-revenue line and no bank or
  insurance accounting: the AIsa study's 26 and 19 more of the same kind (`sources.py`). Within a
  family each company appears once, and no (company, fiscal year) pair is used in two families.
- **As first reported.** For each fiscal year end, the earliest 10-K that reports an annual value
  is taken (by filing date, then accession). In that one filing, the largest of the revenue tags
  (`Revenues`, `RevenueFromContractWithCustomerExcludingAssessedTax`, `SalesRevenueNet`,
  `RevenueFromContractWithCustomerIncludingAssessedTax`) is the total. A figure is used only if
  that filing is the fiscal year's own original 10-K in the EDGAR submissions list, with the same
  accession number and filing date. Non-positive figures are left out.
- **Filings.** Only original 10-Ks count, not 10-K/A. A fiscal year with more than one original
  10-K is left out. The fiscal year a filing question names comes from that 10-K's own
  `NetIncomeLoss` fact, with the same accession number and filing date as the EDGAR submissions
  list, so each filing key is confirmed by both SEC sources. A 10-K without such a fact is left out
  (19 in the window, from companies that tag net income under another name).
- **Nothing from the AIsa study.** Its answer key is public. No question uses a (series, period)
  or (company, fiscal year) pair from its `questions.json`, or from its `practice.json`, whose key
  is public too: 26 series pairs and 25 company pairs, vendored in `study_pairs.json`. A company
  pair is excluded from all three 10-K families, because the study's key also names the filing.
- **Hidden until publication.** The questions (`data/private/questions.jsonl`) and the keys
  (`data/private/keys.jsonl`) stay private. Each service sees only the questions it is asked.
  Their hashes are in `freeze.json`. Each key also holds the series it was drawn from: from the
  window's start to the last observation in the snapshot for macro series, and every fiscal year
  for a company. That series is what the `wrong_period` diagnostic reads.
- **Snapshot.** The build reads a source snapshot in `data/private/sources/`. It touches no
  network, so the same snapshot and seed give the same questions. `data/private/build.json` names
  the snapshot and holds its manifest's hash. The manifest lists the SHA-256 of every response
  fetched. SEC requests carry a descriptive User-Agent with a contact address, as SEC asks, and
  stay at or below 5 a second.

## Splits

The split is stratified by family, and in `tenk_filing` by what is asked:

- **Split A, scoring: 60 questions.** 12 in each 10-K family, 6 in each macro family.
- **Split B, confirmation: 40 questions.** 8 in each 10-K family, 4 in each macro family.

## Services

The 9 services picked at the M1 checkpoint, less `c-f07da905`, which amendment 1 dropped
(`config/services.yaml`). **A service is scored only on
the families it declares there.**

| id | Service | Kind | Families | Rail | Listed price (USD) |
|---|---|---|---|---|---|
| `c-f7fd7f97` | Perplexity search (via Orthogonal) | answer | all 7 | Gateway | 0.010856 |
| `c-f5855c0d` | Exa answer (via AIsa) | answer | all 7 | Gateway | 0.10 |
| `c-0a40a7a5` | Airscale airsearch (via Orthogonal) | answer | all 7 | Gateway | 0.002044 |
| `c-80140fc1` | Income statements (Financial Datasets via Orthogonal) | data | `tenk_revenue`, `tenk_net_income` | Gateway | 0.025 |
| `c-61a74007` | SEC filings (Financial Datasets via Orthogonal) | data | `tenk_filing` | Gateway | 0.025 |
| `c-8ed1ecc8` | US CPI (Financial Datasets via Orthogonal) | data | `cpi_12m` | Gateway | 0.025 |
| `c-855c3bfc` | Treasury yield curve (Financial Datasets via Orthogonal) | data | `treasury_10y` | Gateway | 0.025 |
| `c-03cdf0a3` | FRED series (SqueezeOS) | data | `cpi_12m`, `mortgage_30y`, `treasury_10y`, `fed_funds` | vanilla | 0.001 |

- **Answer services** receive the question text, followed by the FORMAT instruction in
  `config/protocol.json` for the question's unit. For numbers this is the AIsa study's instruction
  verbatim; dates and accession numbers have their own. Prompts are the same for every answer
  service and are not tuned per provider.
- **Data services** receive a request built from the question's `spec` (ticker, CIK, period end,
  series, date) by that service's adapter. The adapter then renders `ANSWER: <value>` from the
  response itself. Adapters are public and can be disputed: when a data service gets a question
  wrong, the cause may be our adapter.
- **Prices.** The price paid is the one in each call's 402 requirements, read before signing. The
  listed price is used only for the estimate below.

## Calls

- **Call plan.** One call per (service, question in a declared family, repetition), with **2
  repetitions**. The plan is sorted by service id, question id and repetition, and the calls are
  numbered from 1 in that order. The sample (below) depends only on this plan and the seed, not on
  the order calls run in or on resumes.
- **Order.** Repetition 1 of every call runs before repetition 2. Within a repetition, calls run
  in ascending order of `sha256("fermata-verify/order/v1\0" || seed || n)`, with n as a
  big-endian u32. Services and questions are interleaved, and the order cannot be predicted
  without the seed.
- **Concurrency.** At most 2 requests in flight per service. 429 and 5xx answers get backoff. No
  load testing, and each listing's terms are followed.
- **Caps, enforced in code before signing.** At most **$0.10 per call**
  (`MAX_PRICE_USD`) and **$60 per run** (`MAX_TOTAL_USD`). A call whose quoted price is above the
  per-call cap, or that would take the run past the run cap, is not paid. It costs nothing and
  counts as `no_answer`, listed separately as refused by a cap. The dry-run before the run reads
  every service's real quotes. A service quoted above the cap is dropped before any paid call, by
  an amendment that gives the reason.
- **Never pay twice.** Failures before payment (network errors, 429, 5xx, an unreadable 402) are
  retried with backoff, up to 4 attempts. After that the call counts as `no_answer` at no cost. A
  request is never resent after a payment was signed and sent. A paid call that fails is recorded
  as failed (`no_answer`), its cost counts, and it is not retried.
- **Latency.** From sending the paid request to the end of the response body.
- **Records.** Every call is one JSON line, with the payment and settlement records, the SHA-256
  of the response body, and the verdict. Response bodies stay private.

## Checker

`bench/src/fermata_bench/checker.py`, ported from the AIsa study's `verify.py`, whose tests it
still passes. On that study's 788 recorded replies it gives the same verdicts and values. No model
grades anything. The last `ANSWER:` line of a reply counts:

- `correct`: a number within tolerance, or a date or accession number equal to the key after
  normalization;
- `wrong`: any other value;
- `abstained`: an ANSWER line with no value the checker can read (`ANSWER: unknown`);
- `no_answer`: no ANSWER line, or the call failed.

Numbers take an optional magnitude word ("391.0 billion"). One lenient rule from the study: in USD
millions, a bare number of 10 million or more is read as whole dollars. Dates are normalized to
YYYY-MM-DD from ISO, compact, month-name forms, or US month/day/year. Accession numbers are
normalized to `NNNNNNNNNN-YY-NNNNNN`, with or without dashes.

**`wrong_period`** is a diagnostic, not a verdict. A wrong answer is flagged when it matches the
same series at another period, or the same company's figure for another fiscal year, under the
key's tolerance or match rule. The flag records how many periods match and the three nearest the
asked one. This was the main failure in the AIsa study. For daily yields, a plausible number often
matches some other day, so the nearest periods are reported along with the flag.

## Sampled proofs

For a committed random sample of paid calls, the request is sent through TLSNotary
(`fermata-attest prove`). The presentation is stored privately and verified offline, and only its
hash is published. **We run the notary**; independent notaries are planned.

- **Rate.** k = 10.
- **Rule.** Call n is sampled when the first 4 bytes of `sha256(seed || n)` are a multiple of k.
  Here n is a big-endian u32 and the 4 bytes are read as a big-endian u32. The rule comes from
  fermata-stellar's `docs/session-escrow.md`, with one seed for the whole run.
- **Unprovable calls.** A call that cannot be proved (for example, the server's TLS version is not
  supported) is recorded as `prove_status: "unprovable"` with the reason.
- **Timing.** The latency of sampled and unsampled calls is compared and reported, because a
  provider might tell them apart.

## Measures

On split A, for each service and each family it declares:

- **n:** calls planned, 2 per question.
- **Counts:** correct, wrong (with the `wrong_period` count), abstained and `no_answer`.
- **Paid but not delivered:** paid calls with a non-2xx response.
- **Accuracy:** correct ÷ n, with a 95% bootstrap interval over questions.
- **Cost per correct answer:** USDC paid for the family's calls ÷ correct calls. Paid calls that
  failed count in the cost. With no correct calls it is undefined, and the service cannot be
  picked on cost.
- **Latency and price:** median latency, and the quoted price against the paid price.

## Recommendation rule

For each family, on split A:

1. A service **qualifies** if its accuracy is at least **95%**. With 2 repetitions this means 12
   of 12 calls in a macro family, and at least 23 of 24 in a 10-K family.
2. **Ranking.** Qualifying services come first, by lowest cost per correct answer. Ties go to
   higher accuracy, then lower median latency, then service id. The other services follow, by
   highest accuracy. Ties there go to lower cost per correct answer, then lower median latency,
   then service id.
3. The **pick** is rank 1. With no qualifying service, that is the most accurate one. The
   **runner-up** is rank 2.

**Confirmation on split B.** The pick and the runner-up of each family run on that family's
split-B questions, with 2 repetitions. This spend is approved separately in chat. The pick is
**confirmed** if the same ranking, applied to their split-B results, still ranks it first. Both
results are reported either way. A pick that is not confirmed is reported as not confirmed, and is
not swapped without a new run.

## Budget

At listed prices, split A is **504 calls for an estimated $16.00**: $12.00 of that is Exa answer at
$0.10 a call. Before amendment 1 it was 516 calls for $16.30. The mainnet dry run of 2026-12-22
quoted every service at its listed price, so $15.996 after the amendment. The split-B confirmation is at most 2 services × 40 questions × 2 repetitions. The
exact total comes from the dry-run against the mainnet quotes, and it is approved in chat before
the buyer wallet is funded. The run cap of $60 is enforced in code whatever the estimate.

## Reported whatever the outcome

- **Every service and family:** the measures above.
- **Every paid call:** the Arc payment record, with its settlement status and transaction where
  there is one.
- **The sample:** sampled calls, their proof status, and the latency comparison.
- **The ledger,** reconciled against the buyer wallet and Gateway balances.
- **Amendments,** below.

## Limitations stated in advance

- Only structured numeric and date facts. Open-ended research is not covered.
- One run is one day's snapshot. Services and prices change, so every score carries its run date.
- 60 scoring and 40 confirmation questions give wide intervals, especially for the 10-question
  macro families.
- Answer services are asked natural-language questions, and data services are called through our
  adapters. An adapter error counts against the data service, until a dispute shows otherwise.
- We run the notary. Independent notaries are planned.
- A provider might tell notarized calls apart by latency. The sample is committed in advance, and
  the latency difference is reported.
- Exa answer is listed at exactly the per-call cap, so any price rise takes it out of the run.
- A key can equal another period's value within its tolerance. In this draw 37 of the 100 keys
  (21 in split A) do: all 10 `treasury_10y` keys, 9 `cpi_12m`, 6 `mortgage_30y`, 6 `fed_funds`,
  4 `tenk_revenue` and 2 `tenk_net_income`, and none in `tenk_filing`. For 8 of the Treasury keys
  such a day lies within a week of the asked one. An answer taken from that period scores correct,
  because the checker scores the value, not where it came from. The tolerances are the study's,
  kept so the two can be compared, and `wrong_period` catches the cases where the value differs.

## Amendments

A change after the freeze is recorded in `freeze.json` with the time, the reason and the old and
new hashes of every file it touches, and listed here.

1. **2026-12-22, before any paid call: `c-f07da905` is dropped.** Financial Datasets' central-bank
   interest rates serve, for the Fed, the midpoint of the target range in daily rows. The
   `fed_funds` questions ask for FRED `FEDFUNDS`, the monthly average effective rate, within ±0.005
   points, and since 2019 the effective rate has sat a few basis points from the midpoint. Every
   call would score `wrong` for what the endpoint serves, not for how well it serves it. This was
   found from the provider's reference while writing the adapter (`docs/PORTING_NOTES.md` row 57)
   and approved in chat at the M5 checkpoint. `fed_funds` is still asked of the three answer
   services and SqueezeOS. Files: `config/services.yaml` and this one.

   Kept as frozen, also approved there: SqueezeOS (`c-03cdf0a3`). Its endpoint documents only each
   series' latest value, so its calls on split A's past dates are expected to answer `unknown`
   (row 58). Its results are reported as they come.
