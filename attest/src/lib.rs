//! fermata-attest, as trimmed for Fermata Verify: a TLSNotary notary, a prover for one paid HTTP
//! request, and offline verification of the presentation it writes.
//!
//! Trimmed from fermata-stellar `apps/attestor` @ c5d99a52
//! (github.com/bilgin-kocak/fermata-stellar, Apache-2.0), which ports Fermata `apps/attestor` @
//! d7cc642 (github.com/bilgin-kocak/fermata); the TLSNotary plumbing comes from WebProof
//! (github.com/bilgin-kocak/webproof-solana) and the upstream `attestation` example. Removed: the
//! Soroban chain view, the attestor service, sessions, predicates, verdict signing and the escrow
//! hashes. See `NOTICE`.

pub mod config;
pub mod http_raw;
pub mod notary;
pub mod origin;
pub mod prove;
pub mod tunnel;
pub mod verify;
