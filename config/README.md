# config

- `services.yaml`: the shortlist of services and the families each one claims to cover, picked by a
  person at the **M1** checkpoint (2026-12-22): 3 answer services and 6 data services.
  `buyer/src/services.ts` loads it and refuses unknown fields, unknown families, non-https URLs
  and anything outside 5–10 services. A test checks every entry against its row in
  `data/candidates.csv`.
- `protocol.json`: the protocol's parameters (**M2**): families with their question counts, splits
  and tolerances, 2 repetitions, the caps, the sample rate k = 10, the call order, the
  recommendation rule, the FORMAT instructions, and the seed commitment. `docs/PROTOCOL.md` says
  the same in words. Tests on both sides (`bench/tests/test_protocol.py`,
  `buyer/test/protocol.test.ts`) check that the code agrees with it. Its hash is in
  `data/freeze.json`, together with `services.yaml`'s, so neither changes without an amendment.
