# attest

A trimmed copy of `fermata-attest` (Rust, TLSNotary pinned at git rev
`47aee45b53e06648c1b2ad3689b367b8c923fdec`) from
[fermata-stellar](https://github.com/bilgin-kocak/fermata-stellar) `apps/attestor`. It keeps the
notary, the prover and offline verification, and drops everything Stellar- or escrow-specific.
It also redacts the x402 payment headers. Ported in **M4**; nothing is here yet.
