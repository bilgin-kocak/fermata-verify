# attest

`fermata-attest`: a trimmed copy of the attestor from
[fermata-stellar](https://github.com/bilgin-kocak/fermata-stellar) `apps/attestor` @ `c5d99a52`,
on TLSNotary v0.1.0-alpha.15 (git rev `47aee45b53e06648c1b2ad3689b367b8c923fdec`). It keeps the
notary, the prover and offline verification. Everything Stellar- or escrow-specific is gone
(see `NOTICE` and each file's header for what was copied and what changed).

**We run the notary.** Its public key is published in [`data/notary.json`](../data/notary.json).
Independent notaries are planned, not in place.

## Commands

```bash
cargo build --release
```

```bash
target/release/fermata-attest keygen --out ../data/private/notary.key
```

```bash
target/release/fermata-attest notary --listen 127.0.0.1:7047 --key-file ../data/private/notary.key --roots mozilla
```

```bash
target/release/fermata-attest prove --url https://seller.example/answer --method POST --headers-from - --body @body.json --roots mozilla --out call.presentation --response-out call.response.json
```

```bash
target/release/fermata-attest verify --offline call.presentation --roots mozilla --notary-key 02...
```

- `keygen` writes a new secp256k1 notary key (mode 0600, never overwrites) and prints the public
  key. `pubkey --key-file` prints it again.
- `notary` serves one MPC-TLS session per TCP connection and signs attestations with
  `SECP256K1ETH`. The notary checks the seller's certificate too, so it needs the same roots as the
  prover (`--ca` for a test CA, `--roots mozilla` for real sellers).
- `prove` sends one HTTPS request through the notary and writes a presentation. It always prints
  one JSON object, success or not, and exits 0 only when a presentation was written. Headers
  are best given on stdin (`--headers-from -`), so a signed payment never appears in a process
  list.
- `verify --offline` checks a presentation with no network: the notary's signature against the
  published key, the seller's certificate chain and server name, and the transcript. It prints
  the method, target, status and the SHA-256 of the revealed response body.

## What a presentation reveals

Everything in the request and the response, except the values of these request headers:
`authorization`, `cookie`, `proxy-authorization`, and the x402 payment headers `x-payment` (v1)
and `payment-signature` (v2). Their names stay visible, and `verify` lists them as
`hiddenHeaders`. Verification fails if any byte outside those values is hidden, or if the
response is not fully revealed.

Presentations hold the provider's response, which may be licensed data. They stay private
(`data/private/runs/<id>/presentations/`). Only their SHA-256 is published, and a provider can
get the full evidence for its own calls privately, on request or in a dispute.

## Never paying twice

The request a prover sends carries a signed x402 payment, so a second send could pay twice.
`prove` reports the phase it reached:

| Phase | What happened | Retried? |
|-------|---------------|----------|
| `setup` | MPC setup with the notary failed. The seller was not contacted. | Yes, up to `--attempts`. |
| `handshake` | The seller's socket was opened, but no TLS application data was written (for example, the seller speaks only TLS 1.3). | Not by the prover. |
| `sent` | At least one TLS application-data record (or a record it could not read) went to the seller. | Never. |

The phase only moves forward, and the prover decides it from the bytes it writes to the seller's
socket, before writing them. The buyer (`buyer/src/prover.ts`) runs each attempt in a fresh
process with `--attempts 1`, and retries only `setup`. After `handshake` it sends the same signed
request, with the same nonce, once without the prover, and records the call as `unprovable`. After
`sent`, or if the prover's result is missing, it sends nothing more.

## Limits of this TLSNotary build

- TLS 1.2 only, with `ECDHE-ECDSA-AES128-GCM-SHA256` or `ECDHE-RSA-AES128-GCM-SHA256`, and key
  exchange on P-256 only. A seller that offers none of these is `unprovable`.
- At most `--max-sent` bytes sent and `--max-recv` received (CLI defaults 4,096 and 16,384; the
  buyer passes 6,144 and 131,072). A response past `--max-recv` fails the session after the
  request was sent, so the buyer's limit is far above the shortlist's documented responses. The
  limit costs nothing on a small response: proving time follows the bytes received.
- The notary ends a session after `--timeout-secs` (default 240), above the buyer's 200 s bound
  on an attempt.
  A larger response fails in phase `sent`: the call is paid and answered, and it is
  `unprovable`.
- A healthy session takes 1 to 2 seconds and about 66 MB of traffic with the notary. MPC setup
  occasionally stalls; the setup timeout catches that before the seller is contacted.

## Tests

```bash
cargo test --release
```

```bash
cargo test --release -- --include-ignored --test-threads 1
```

The ignored tests run real MPC-TLS sessions against a local Node HTTPS seller with a test
CA (`scripts/gen-test-ca.sh`), and need `node` and `openssl`. They check that a paid call
reaches the seller exactly once and verifies offline, that the payment header is hidden, that
a TLS 1.3-only seller is never sent the request, that a failure after sending is not retried,
and that a setup failure is retried without contacting the seller.
