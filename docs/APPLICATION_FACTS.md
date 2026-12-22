# Application facts

**Not generated yet: no real run is published.** This file is written from the publication, never
by hand. Once the split-A and split-B runs are published to `data/published/` (docs/RUNNING.md,
step 12), the command below replaces this page:

```bash
uv run fermata-bench application-facts --site-url https://<host>
```

It reads `data/published/index.json` and the runs it names. It writes numbers only, each read
from a published file: the services scored, the questions, the paid calls, the USDC charged and how
the ledger reconciled with the Gateway balance, the accuracy and cost-per-correct-answer ranges,
each family's pick with its split-B confirmation, the sampled proofs by status, the median latency
of sampled and other calls, the anchor transactions, and links.

It refuses to write the sample (a testnet run against our own mock sellers) to this file. To see
the format, write the sample's facts somewhere else:

```bash
uv run fermata-bench application-facts --root data/sample --out /tmp/application-facts-sample.md
```

The code is `bench/src/fermata_bench/facts.py`, and its tests are in `bench/tests/test_facts.py`.
