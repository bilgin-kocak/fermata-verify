# data

- `candidates.csv`: every Arc listing found by discovery (M1), one row per method and URL, with
  price, rail, suggested class and families, and the unpaid 402 probe result. Schema cells longer
  than 32,000 characters are cut, with a marker.
- `candidates.md`: the relevant candidates from the CSV as a readable table, for the shortlist.

- `freeze.json` (M2): the SHA-256 of the hidden questions and keys, the protocol, its parameters,
  the shortlist, the checker and the builder, written before any paid call. A change after that is
  an appended amendment. `uv run fermata-bench verify-freeze` checks it, and CI checks the public
  files.

- `notary.json` (M4): the public key of the TLSNotary notary we run. A presentation counts as
  proved only if it is signed by this key and verifies offline (`fermata-attest verify
  --offline --notary-key <key>`). The private key is `private/notary.key` on the notary's machine.

- `dry-runs/` (M5): the quotes of each mainnet dry run (`run.ts --dry-run`, unpaid): per service
  the listed and quoted price, the planned calls and the payment terms of the option it would pay.
  The full 402 challenges go to `private/dry-runs/`, because sellers echo the request URL in them,
  which would name questions.

- `runs/`: ledgers and call records of runs in progress, one JSON line per call. They hold hashes
  of response bodies, never the bodies themselves. `runs/<run>/analysis/` (M6) holds what
  `fermata-bench analyze` writes: `analysis.json`, `tables.md`, `charts/` as SVG and PNG, and for
  a split-A run the split-B `confirmation-plan.json` ([METHODOLOGY.md](../docs/METHODOLOGY.md)).
  `runs/<run>/run.json` (M7) is the public run file, in RFC 8785 canonical form. Its SHA-256 is the
  root that `anchor.json`, next to it, records as anchored on Arc ([ANCHOR.md](../docs/ANCHOR.md)).
- `published/` (M8): the published results, written by `fermata-bench publish` once publishing is
  approved, and read by the site, the API and the MCP server. Empty until then.
  - `index.json`: every published run with its date, root, anchor transaction and the SHA-256 of
    each of its files, and which run is current for scoring (split A) and for confirmation
    (split B).
  - `notary.json`: the notary's public key, as above.
  - `<run_id>/`: `run.json`, the anchored run file, byte for byte, and `anchor.json`; then taken
    from it, `questions.jsonl`, `keys.jsonl`, `calls.jsonl` and `settlements.jsonl`; the analysis
    (`analysis.json`, `tables.md`, `charts/`); `services.json`, how each service was called and
    paid; and what the run followed (`protocol.md`, `protocol.json`, `freeze.json`). A split-B run
    adds `confirmation.json`. No response body and no ANSWER line is in any of them.
- `sample/` (M8): the same layout built from `runs/testnet-m4-2/`, a testnet run against our own
  mock sellers, to show the format and to test the site and API. Its services are test sellers,
  not providers, and every page and answer built from it says so. `publish` keeps the two apart:
  it refuses a mock run for `published/` and a real one for `sample/`.
- `private/`: **gitignored.** Discovery snapshots (`private/discovery/`, a cache for
  `discover --from`), the secret seed (`seed.hex`), the source snapshots the questions were built
  from (`sources/<time>/`, with a manifest of every response's hash), the hidden questions and
  keys (`questions.jsonl`, `keys.jsonl`, `build.json`), response bodies and TLSNotary
  presentations, and the private reports to providers (`reports/<run_id>/`, M8). These files exist only where they were made: keep a copy, because the freeze
  commits to their hashes and the run needs them. Provider data may be licensed, so full evidence goes only
  privately to the provider concerned, on request or in a dispute.
