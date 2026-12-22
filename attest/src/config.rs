//! Loading trust roots and the notary key.
//!
//! `load_roots` and `trust_roots` are copied unchanged from fermata-stellar
//! `apps/attestor/src/config.rs` @ c5d99a52 (github.com/bilgin-kocak/fermata-stellar, Apache-2.0).
//! Removed: the predicate store (escrow-specific). Added: `key_from_file`.

use std::path::Path;

use anyhow::{Context, Result, anyhow};
use tlsn::webpki::CertificateDer;

use crate::origin::parse_hex32;

/// All certificates in a PEM file (a vendor's dev CA, or a bundle).
pub fn load_roots(path: &Path) -> Result<Vec<CertificateDer>> {
    let pem = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    let text = String::from_utf8_lossy(&pem);
    let mut out = Vec::new();
    for block in text
        .split("-----END CERTIFICATE-----")
        .filter(|b| b.contains("-----BEGIN CERTIFICATE-----"))
    {
        let block = format!("{block}-----END CERTIFICATE-----\n");
        out.push(
            CertificateDer::from_pem_slice(block.as_bytes())
                .map_err(|_| anyhow!("bad PEM in {}", path.display()))?,
        );
    }
    anyhow::ensure!(!out.is_empty(), "no certificate in {}", path.display());
    Ok(out)
}

/// The trust roots for vendor certificates: the PEM files in `ca` (dev CAs), plus Mozilla's root
/// program when `mozilla` is set (real vendors). At least one source is required.
pub fn trust_roots(ca: &[std::path::PathBuf], mozilla: bool) -> Result<Vec<CertificateDer>> {
    let mut roots = Vec::new();
    for path in ca {
        roots.extend(load_roots(path)?);
    }
    if mozilla {
        roots.extend(tlsn::webpki::RootCertStore::mozilla().roots);
    }
    anyhow::ensure!(
        !roots.is_empty(),
        "no trust roots: pass --ca <pem> and/or --roots mozilla"
    );
    Ok(roots)
}

/// A 32-byte hex key from a file (the notary's signing key, kept in `data/private/`).
pub fn key_from_file(path: &Path) -> Result<[u8; 32]> {
    let text =
        std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    parse_hex32(&text)
        .with_context(|| format!("{} does not hold a 32-byte hex key", path.display()))
}
