# data

- `candidates.csv`: every Arc listing found by discovery (M1), one row per method and URL, with
  price, rail, suggested class and families, and the unpaid 402 probe result. Schema cells longer
  than 32,000 characters are cut, with a marker.
- `candidates.md`: the relevant candidates from the CSV as a readable table, for the shortlist.

- `runs/`: ledgers and call records of runs in progress, one JSON line per call. They hold hashes
  of response bodies, never the bodies themselves.
- `published/<run_id>/`: what a published run contains (M8).
- `private/`: **gitignored.** Discovery snapshots (`private/discovery/`, a cache for
  `discover --from`), response bodies, answer keys before publication, TLSNotary
  presentations and the sampling seed. Provider data may be licensed, so full evidence goes only
  privately to the provider concerned, on request or in a dispute.
