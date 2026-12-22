# config

- `services.yaml`: the shortlist of services and the families each one claims to cover, picked by a
  person at the **M1** checkpoint (2026-12-22): 3 answer services and 6 data services.
  `buyer/src/services.ts` loads it and refuses unknown fields, unknown families, non-https URLs
  and anything outside 5–10 services. A test checks every entry against its row in
  `data/candidates.csv`.
- Protocol parameters (repetitions, caps, the sample rate k): **M2**, frozen before any paid call.
