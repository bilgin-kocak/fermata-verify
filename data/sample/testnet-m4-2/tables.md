# Analysis of run `testnet-m4-2`

Mock run on `eip155:5042002`, no split, 2 repetitions, 6 questions. 60 calls planned, 60 paid, $0.060000 USDC charged, 12 paid but not delivered.

Accuracy is correct ÷ calls planned, with a 95% percentile bootstrap interval over questions (10,000 resamples, seed 0). Cost is the USDC charged for the family's calls.

## fed_funds

| Service | n | Correct | Wrong (other period) | Abstained | No answer | Paid, not delivered | Accuracy [95% interval] | USDC | Cost per correct | Median latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mock-answer-tls13` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-data` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-answer` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-fails-after-payment` | 2 | 0 | 0 (0) | 0 | 2 | 2 | 0% [0%, 0%] | $0.0020 | — | 0.2 s |
| `mock-wrong-period` | 2 | 0 | 2 (2) | 0 | 0 | 0 | 0% [0%, 0%] | $0.0020 | — | 0.3 s |

**Pick:** `mock-answer-tls13`, qualifies (accuracy at least 95%). **Runner-up:** `mock-data`.

mock-answer-tls13 − mock-data, accuracy by question: +0.0% [+0.0%, +0.0%]; wins/losses/ties 0/0/1; sign test p = —. Descriptive; the rule above decides.

## tenk_filing

| Service | n | Correct | Wrong (other period) | Abstained | No answer | Paid, not delivered | Accuracy [95% interval] | USDC | Cost per correct | Median latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mock-answer-tls13` | 4 | 4 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0040 | $0.0010 | 0.2 s |
| `mock-data` | 4 | 4 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0040 | $0.0010 | 0.2 s |
| `mock-answer` | 4 | 4 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0040 | $0.0010 | 0.3 s |
| `mock-wrong-period` | 4 | 0 | 4 (4) | 0 | 0 | 0 | 0% [0%, 0%] | $0.0040 | — | 0.2 s |
| `mock-fails-after-payment` | 4 | 0 | 0 (0) | 0 | 4 | 4 | 0% [0%, 0%] | $0.0040 | — | 0.3 s |

**Pick:** `mock-answer-tls13`, qualifies (accuracy at least 95%). **Runner-up:** `mock-data`.

mock-answer-tls13 − mock-data, accuracy by question: +0.0% [+0.0%, +0.0%]; wins/losses/ties 0/0/2; sign test p = —. Descriptive; the rule above decides.

## tenk_net_income

| Service | n | Correct | Wrong (other period) | Abstained | No answer | Paid, not delivered | Accuracy [95% interval] | USDC | Cost per correct | Median latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mock-answer` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-answer-tls13` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-data` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-wrong-period` | 2 | 0 | 2 (2) | 0 | 0 | 0 | 0% [0%, 0%] | $0.0020 | — | 0.2 s |
| `mock-fails-after-payment` | 2 | 0 | 0 (0) | 0 | 2 | 2 | 0% [0%, 0%] | $0.0020 | — | 0.2 s |

**Pick:** `mock-answer`, qualifies (accuracy at least 95%). **Runner-up:** `mock-answer-tls13`.

mock-answer − mock-answer-tls13, accuracy by question: +0.0% [+0.0%, +0.0%]; wins/losses/ties 0/0/1; sign test p = —. Descriptive; the rule above decides.

## tenk_revenue

| Service | n | Correct | Wrong (other period) | Abstained | No answer | Paid, not delivered | Accuracy [95% interval] | USDC | Cost per correct | Median latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mock-data` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-answer-tls13` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-answer` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.3 s |
| `mock-wrong-period` | 2 | 0 | 2 (2) | 0 | 0 | 0 | 0% [0%, 0%] | $0.0020 | — | 0.2 s |
| `mock-fails-after-payment` | 2 | 0 | 0 (0) | 0 | 2 | 2 | 0% [0%, 0%] | $0.0020 | — | 0.2 s |

**Pick:** `mock-data`, qualifies (accuracy at least 95%). **Runner-up:** `mock-answer-tls13`.

mock-data − mock-answer-tls13, accuracy by question: +0.0% [+0.0%, +0.0%]; wins/losses/ties 0/0/1; sign test p = —. Descriptive; the rule above decides.

## treasury_10y

| Service | n | Correct | Wrong (other period) | Abstained | No answer | Paid, not delivered | Accuracy [95% interval] | USDC | Cost per correct | Median latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mock-answer-tls13` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-data` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.2 s |
| `mock-answer` | 2 | 2 | 0 (0) | 0 | 0 | 0 | 100% [100%, 100%] | $0.0020 | $0.0010 | 0.3 s |
| `mock-fails-after-payment` | 2 | 0 | 0 (0) | 0 | 2 | 2 | 0% [0%, 0%] | $0.0020 | — | 0.2 s |
| `mock-wrong-period` | 2 | 0 | 2 (2) | 0 | 0 | 0 | 0% [0%, 0%] | $0.0020 | — | 0.3 s |

**Pick:** `mock-answer-tls13`, qualifies (accuracy at least 95%). **Runner-up:** `mock-data`.

mock-answer-tls13 − mock-data, accuracy by question: +0.0% [+0.0%, +0.0%]; wins/losses/ties 0/0/1; sign test p = —. Descriptive; the rule above decides.

## Reconciliation

| Rail | Ledger | Balance change | Still open | Difference | Within $0.001 |
| --- | ---: | ---: | ---: | ---: | --- |
| gateway | $0.060000 | $0.060000 | $0.000000 | $0.000000 | yes |
| vanilla | $0.000000 | $0.000000 | $0.000000 | $0.000000 | yes |

## Proofs and timing

Paid calls sampled for a proof: 19, median latency 0.3 s, 13 correct. Not sampled: 41, 0.2 s, 23 correct. A sampled call runs over the prover's MPC-TLS connection, which can be slower; latency counts from sending the request to the end of the body either way. The comparison is reported because a provider might tell sampled calls apart.

| Service | Sampled | Proof status | Median latency, sampled (calls) | Median latency, unsampled (calls) | Correct, sampled / unsampled |
| --- | ---: | --- | ---: | ---: | ---: |
| `mock-answer` | 6 | proved 6 | 0.3 s (6) | 0.2 s (6) | 6 / 6 |
| `mock-data` | 5 | proved 5 | 0.3 s (5) | 0.2 s (7) | 5 / 7 |
| `mock-fails-after-payment` | 5 | proved 5 | 0.3 s (5) | 0.2 s (7) | 0 / 0 |
| `mock-wrong-period` | 1 | proved 1 | 0.3 s (1) | 0.2 s (11) | 0 / 0 |
| `mock-answer-tls13` | 2 | unprovable 2 | 0.2 s (2) | 0.2 s (10) | 2 / 10 |

## Prices (USDC a call)

| Service | Listed | Quoted | Paid | Paid ≠ quoted |
| --- | ---: | --- | --- | ---: |
| `mock-answer` | — | 0.001000 | 0.001000 | 0 |
| `mock-data` | — | 0.001000 | 0.001000 | 0 |
| `mock-fails-after-payment` | — | 0.001000 | 0.001000 | 0 |
| `mock-wrong-period` | — | 0.001000 | 0.001000 | 0 |
| `mock-answer-tls13` | — | 0.001000 | 0.001000 | 0 |
