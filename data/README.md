# data

- `runs/`: ledgers and call records of runs in progress, one JSON line per call. They hold hashes
  of response bodies, never the bodies themselves.
- `published/<run_id>/`: what a published run contains (M8).
- `private/`: **gitignored.** Response bodies, answer keys before publication, TLSNotary
  presentations and the sampling seed. Provider data may be licensed, so full evidence goes only
  privately to the provider concerned, on request or in a dispute.
