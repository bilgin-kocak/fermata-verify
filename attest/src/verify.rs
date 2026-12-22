//! Offline verification of a presentation: the notary's signature, the server certificate, the
//! transcript commitments, and the redaction policy. No network.
//!
//! Copied from fermata-stellar `apps/attestor/src/verify.rs` @ c5d99a52
//! (github.com/bilgin-kocak/fermata-stellar, Apache-2.0), itself from Fermata
//! `apps/attestor/src/verify.rs` @ d7cc642. Kept unchanged: `verify_presentation` (step 0 there)
//! and the origin check. Removed: the escrow binding checks (service, hold, call id, chain time),
//! the predicate and the signed verdict. Changed: the presentation hash is SHA-256 (the ledger's
//! hash) rather than keccak256, and the notary check compares the key itself with the published
//! one rather than its keccak256 with a registered hash.

use std::fmt;

use serde::Serialize;
use tlsn::{
    attestation::{
        CryptoProvider,
        presentation::{Presentation, PresentationOutput},
    },
    connection::ServerName,
    verifier::ServerCertVerifier,
    webpki::{CertificateDer, RootCertStore},
};

use crate::{
    http_raw::{self, RawRequest, RawResponse},
    origin::{Origin, sha256_hex, to_hex},
    prove::REDACTED_HEADERS,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Check {
    Presentation,
    Notary,
    Origin,
    Request,
}

#[derive(Debug)]
pub struct VerifyError {
    pub check: Check,
    pub detail: String,
}

impl fmt::Display for VerifyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?} check failed: {}", self.check, self.detail)
    }
}

impl std::error::Error for VerifyError {}

fn fail<T>(check: Check, detail: impl Into<String>) -> Result<T, VerifyError> {
    Err(VerifyError {
        check,
        detail: detail.into(),
    })
}

/// What a presentation proves, after cryptographic verification.
#[derive(Clone, Debug)]
pub struct VerifiedCall {
    /// SHA-256 of the presentation's bytes, as the ledger records it.
    pub presentation_sha256: String,
    pub notary_key: Vec<u8>,
    pub server_name: String,
    /// TLS session time (seconds), as attested by the notary.
    pub time: u64,
    /// Sent bytes; hidden bytes are replaced by `*`.
    pub sent: Vec<u8>,
    pub received: Vec<u8>,
    pub request: RawRequest,
    /// `Err` when the response is not parseable HTTP.
    pub response: Result<RawResponse, String>,
    /// Hidden byte ranges of the sent transcript.
    pub redacted: Vec<(usize, usize)>,
}

impl VerifiedCall {
    pub fn host_header(&self) -> Option<&str> {
        http_raw::header(&self.request.headers, "host")
    }

    /// The origin this presentation is against: TLS identity + the port from the Host header.
    pub fn origin(&self) -> Result<Origin, VerifyError> {
        let Some(host) = self.host_header() else {
            return fail(Check::Origin, "no Host header");
        };
        let (host_part, port) = match host.rsplit_once(':') {
            Some((h, p)) => match p.parse::<u16>() {
                Ok(p) => (h, p),
                Err(_) => return fail(Check::Origin, format!("bad port in Host {host:?}")),
            },
            None => (host, 443),
        };
        if !host_part.eq_ignore_ascii_case(&self.server_name) {
            return fail(
                Check::Origin,
                format!(
                    "Host {host:?} does not name the TLS server {}",
                    self.server_name
                ),
            );
        }
        Origin::new(&self.server_name, port).or_else(|e| fail(Check::Origin, format!("{e:#}")))
    }
}

/// Step 0: deserialize, verify the notary signature, the server certificate against `roots` (the
/// only trust anchors) and the transcript commitments. Checks the redaction policy.
pub fn verify_presentation(
    bytes: &[u8],
    roots: &[CertificateDer],
) -> Result<VerifiedCall, VerifyError> {
    use Check::Presentation as P;
    let presentation: Presentation =
        bincode::deserialize(bytes).or_else(|e| fail(P, format!("does not deserialize: {e}")))?;
    let notary_key = presentation.verifying_key().data.clone();
    let cert = ServerCertVerifier::new(&RootCertStore {
        roots: roots.to_vec(),
    })
    .or_else(|e| fail(P, e.to_string()))?;
    let provider = CryptoProvider {
        cert,
        ..Default::default()
    };
    let PresentationOutput {
        server_name,
        connection_info,
        transcript,
        ..
    } = presentation
        .verify(&provider)
        .or_else(|e| fail(P, format!("verification failed: {e}")))?;
    let Some(ServerName::Dns(dns)) = server_name else {
        return fail(P, "no server identity");
    };
    let Some(mut transcript) = transcript else {
        return fail(P, "no transcript");
    };

    if !transcript.received_unauthed().is_empty() {
        return fail(Check::Request, "response is not fully revealed");
    }
    let hidden: Vec<(usize, usize)> = transcript
        .sent_unauthed()
        .iter()
        .map(|r| (r.start, r.end))
        .collect();
    transcript.set_unauthed(b'*');
    let sent = transcript.sent_unsafe().to_vec();
    let received = transcript.received_unsafe().to_vec();

    let request = http_raw::parse_request(&sent)
        .or_else(|e| fail(Check::Request, format!("request: {e:#}")))?;
    // Every hidden byte must sit inside the value of an allowed header.
    let allowed = crate::prove::redaction_ranges(&sent, &REDACTED_HEADERS)
        .or_else(|e| fail(Check::Request, format!("{e:#}")))?;
    for (a, b) in &hidden {
        if !allowed.iter().any(|r| r.start <= *a && *b <= r.end) {
            return fail(
                Check::Request,
                format!("bytes {a}..{b} hidden outside the values of {REDACTED_HEADERS:?}"),
            );
        }
    }
    let response = http_raw::parse_response(&received).map_err(|e| format!("{e:#}"));

    Ok(VerifiedCall {
        presentation_sha256: sha256_hex(bytes),
        notary_key,
        server_name: dns.as_str().to_ascii_lowercase(),
        time: connection_info.time,
        sent,
        received,
        request,
        response,
        redacted: hidden,
    })
}

/// The notary check: the presentation is signed by `expected` (compressed SEC1 bytes), the
/// notary whose public key we publish.
pub fn check_notary(v: &VerifiedCall, expected: &[u8]) -> Result<(), VerifyError> {
    if v.notary_key != expected {
        return fail(
            Check::Notary,
            format!(
                "signed by notary key {}, not the published {}",
                to_hex(&v.notary_key),
                to_hex(expected)
            ),
        );
    }
    Ok(())
}

/// The request headers whose values are hidden: allowed headers whose every value byte is masked.
pub fn hidden_headers(v: &VerifiedCall) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for (name, value) in &v.request.headers {
        let masked = !value.is_empty() && value.bytes().all(|b| b == b'*');
        if masked && REDACTED_HEADERS.contains(&name.as_str()) && !names.contains(name) {
            names.push(name.clone());
        }
    }
    names
}
