# Limitations

Stated up front, not hidden. They apply to every published score.

- **Structured facts only.** Questions are numeric and date facts with an official source (SEC
  EDGAR, FRED, BLS). Open-ended research is not covered.
- **One day's snapshot.** Services and prices change, so every score carries its run date.
- **Wide intervals.** With 60 scoring and 40 confirmation questions spread across families, the
  confidence intervals are wide.
- **We run the notary.** TLSNotary proofs are made with a notary we operate. Independent notaries
  are planned.
- **Notarized calls might be detectable.** A provider might tell notarized calls apart, for example
  by their latency. The sample is committed in advance, and the latency difference is reported.
  Every paid request sends the same HTTP headers whether it is proved or not, but the TLS layer
  differs: the prover speaks TLS 1.2 with its own ClientHello and closes the connection, while
  plain calls usually use TLS 1.3 ([PORTING_NOTES.md](PORTING_NOTES.md) row 52).
- **Some sellers cannot be proved.** This TLSNotary build speaks only TLS 1.2 with AES-128-GCM on
  P-256. A sampled call to a seller without them is still made once and scored, and recorded as
  `unprovable` with the reason.
- **Our data adapters could be wrong.** They are public, and providers can dispute a score (see
  [DISPUTES.md](DISPUTES.md)). They were written from each provider's published reference and
  tested against synthetic bodies in those shapes; a paid response may differ from its docs.
- **A service is scored on what we asked of it.** The families each service is scored on were
  picked at M1 from its listing. Two picks do not fit what the endpoint serves
  ([PORTING_NOTES.md](PORTING_NOTES.md) rows 57 and 58): Financial Datasets' interest rates give the
  Fed's target-range midpoint, not the effective rate the `fed_funds` questions ask for, and
  SqueezeOS's FRED endpoint gives only each series' latest value, while the questions ask for past
  dates. Their scores on those families say that, not how well they serve what they serve.
