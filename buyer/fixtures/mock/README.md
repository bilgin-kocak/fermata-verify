# Mock-run fixtures

Six made-up questions and keys for the M3 mock sellers and the buyer tests. The company and every
figure are invented. They are **not** real data and **not** part of the benchmark, so they can be
sent to mock sellers (locally or on Arc testnet) and committed. The real questions and keys stay
in `data/private/`.

The records have the same shape as `bench/`'s: each key carries the series it was drawn from, so
the Python checker's `wrong_period` diagnostic works on mock runs too.
