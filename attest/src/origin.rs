//! The provider's origin (TLS server name and port), URL splitting, and byte helpers.
//!
//! `Origin` is copied from fermata-stellar `crates/fermata-verdict/src/hashes.rs` @ c5d99a52
//! (github.com/bilgin-kocak/fermata-stellar, Apache-2.0), without `hash()`: the origin hash
//! belonged to the escrow. `split_url` is from fermata-stellar `apps/attestor/src/serve.rs`.
//! `sha256_hex` replaces the escrow's keccak256 hashes: Fermata Verify's ledger records SHA-256.

use anyhow::{Context, Result, anyhow, bail};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Origin {
    pub host: String,
    pub port: u16,
}

impl Origin {
    pub fn new(host: &str, port: u16) -> Result<Self> {
        let host = host.to_ascii_lowercase();
        if host.is_empty()
            || !host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        {
            bail!("origin host must be a DNS name: {host:?}");
        }
        Ok(Self { host, port })
    }

    /// The value a request to this origin carries in its `Host` header.
    pub fn host_header(&self) -> String {
        if self.port == 443 {
            self.host.clone()
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

/// `https://host[:port]/path?query` → (origin, origin-form target). Only https is accepted.
pub fn split_url(url: &str) -> Result<(Origin, String)> {
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| anyhow!("only https:// URLs can be proved: {url}"))?;
    let (authority, target) = match rest.find(['/', '?']) {
        Some(i) if rest.as_bytes()[i] == b'/' => (&rest[..i], rest[i..].to_string()),
        Some(i) => (&rest[..i], format!("/{}", &rest[i..])),
        None => (rest, "/".to_string()),
    };
    if authority.contains('@') {
        bail!("user info is not allowed in {url}");
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) => (
            h,
            p.parse::<u16>()
                .with_context(|| format!("bad port in {url}"))?,
        ),
        None => (authority, 443),
    };
    Ok((Origin::new(host, port)?, target))
}

/// 32 bytes of hex, with or without `0x`.
pub fn parse_hex32(s: &str) -> Result<[u8; 32]> {
    let s = s.trim();
    let bytes = hex::decode(s.strip_prefix("0x").unwrap_or(s)).context("not hex")?;
    bytes
        .try_into()
        .map_err(|b: Vec<u8>| anyhow!("expected 32 bytes, got {}", b.len()))
}

pub fn to_hex(bytes: &[u8]) -> String {
    hex::encode(bytes)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_urls() {
        let (o, t) = split_url("https://Mock.Example:8443/answer?x=1").unwrap();
        assert_eq!(
            (o.host.as_str(), o.port, t.as_str()),
            ("mock.example", 8443, "/answer?x=1")
        );
        assert_eq!(o.host_header(), "mock.example:8443");
        let (o, t) = split_url("https://api.example?q=2").unwrap();
        assert_eq!(
            (o.port, t.as_str(), o.host_header()),
            (443, "/?q=2", "api.example".to_string())
        );
        assert_eq!(split_url("https://api.example").unwrap().1, "/");
        assert!(split_url("http://api.example/").is_err());
        assert!(split_url("https://u:p@api.example/").is_err());
        assert!(split_url("https://127.0.0.1:1/").is_ok());
        assert!(split_url("https://bad_host/").is_err());
    }

    #[test]
    fn parses_hex_keys() {
        assert_eq!(
            parse_hex32(&format!("0x{}", "11".repeat(32))).unwrap(),
            [0x11; 32]
        );
        assert!(parse_hex32("11").is_err());
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }
}
