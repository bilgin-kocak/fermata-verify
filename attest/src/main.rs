//! `fermata-attest notary | prove | verify --offline | keygen | pubkey`
//!
//! Trimmed from fermata-stellar `apps/attestor/src/main.rs` @ c5d99a52
//! (github.com/bilgin-kocak/fermata-stellar, Apache-2.0), itself from Fermata
//! `apps/attestor/src/main.rs` @ d7cc642. Kept: `notary`, `prove` and their TLSNotary flags
//! (`--notary`, `--ca`, `--roots`, `--resolve`, `--attempts`, `--max-sent`, `--max-recv`, repeatable
//! `-H/--header`, `--body` or `@file`), and `verify --offline`. Removed: `serve`, `hashes`, the
//! chain flags and the verdict key (all escrow-specific), and `--call-id`. Added for paid calls:
//! `--headers-from` (headers on stdin, so a signed payment header never sits in the process
//! list), `--response-out`, a `phase` in every `prove` result, `keygen` and `pubkey`.
//!
//! `prove` always prints one JSON object on stdout, success or not, and exits 0 only when it
//! wrote a presentation. `"phase"` says how far it got: `setup` (the seller was never contacted),
//! `handshake` (contacted, but no request data was written) or `sent` (the request may have reached
//! the seller). A caller that gets no JSON must assume `sent`.

use std::{collections::HashMap, io::Read as _, path::PathBuf, sync::Arc, time::Duration};

use anyhow::{Context, Result, bail, ensure};
use base64::Engine as _;
use clap::{Args, Parser, Subcommand};
use serde_json::{Value, json};
use tokio::net::TcpListener;

use fermata_attest::{
    config::{key_from_file, trust_roots},
    notary,
    origin::{parse_hex32, sha256_hex, split_url, to_hex},
    prove::{self, Phase, Progress, ProveRequest},
    tunnel::Proxy,
    verify,
};

#[derive(Parser)]
#[command(
    name = "fermata-attest",
    version,
    about = "TLSNotary notary, prover and offline verifier"
)]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Run the notary: one MPC-TLS session per TCP connection, attestations signed with its key.
    Notary {
        #[arg(long, default_value = "127.0.0.1:7047")]
        listen: String,
        /// PEM with the vendor CA(s) (repeatable).
        #[arg(long)]
        ca: Vec<PathBuf>,
        /// `mozilla`: also trust Mozilla's root program (real vendors).
        #[arg(long, value_parser = ["mozilla"])]
        roots: Option<String>,
        /// File holding the notary's 32-byte secp256k1 key in hex (see `keygen`).
        #[arg(long, conflicts_with = "key")]
        key_file: Option<PathBuf>,
        /// The key itself, in hex. Prefer `--key-file`.
        #[arg(long, env = "NOTARY_PRIVATE_KEY", hide_env_values = true)]
        key: Option<String>,
        /// Bound on one session. Above the buyer's 200 s bound on a proving attempt, which is
        /// above its 180 s bound on a paid call.
        #[arg(long, default_value_t = 240)]
        timeout_secs: u64,
    },
    /// Prove one HTTPS request through the notary and write its presentation.
    Prove(ProveArgs),
    /// Verify a presentation. Only offline verification is kept: no chain, no network.
    Verify {
        presentation: PathBuf,
        /// Required: verification here never touches the network.
        #[arg(long)]
        offline: bool,
        /// PEM with the vendor CA(s) (repeatable).
        #[arg(long)]
        ca: Vec<PathBuf>,
        #[arg(long, value_parser = ["mozilla"])]
        roots: Option<String>,
        /// The published notary public key (compressed SEC1, hex). Required unless
        /// `--any-notary`.
        #[arg(long)]
        notary_key: Option<String>,
        /// Accept any notary (prints its key). For inspecting a presentation only.
        #[arg(long, conflicts_with = "notary_key")]
        any_notary: bool,
        /// Write the revealed response body here.
        #[arg(long)]
        body_out: Option<PathBuf>,
    },
    /// Create a notary key file (mode 0600; refuses to overwrite) and print its public key.
    Keygen {
        #[arg(long)]
        out: PathBuf,
    },
    /// Print the public key of a notary key file.
    Pubkey {
        #[arg(long)]
        key_file: PathBuf,
    },
}

#[derive(Args)]
struct ProveArgs {
    #[command(flatten)]
    net: Net,
    #[arg(long)]
    url: String,
    #[arg(long, default_value = "GET")]
    method: String,
    /// `name: value` (repeatable).
    #[arg(short = 'H', long = "header")]
    headers: Vec<String>,
    /// More `name: value` lines from a file, or `-` for stdin.
    #[arg(long)]
    headers_from: Option<String>,
    /// The request body, or `@path`.
    #[arg(long, default_value = "")]
    body: String,
    /// Where to write the presentation (written only when the whole session succeeds).
    #[arg(long)]
    out: PathBuf,
    /// Where to write the response as the prover read it (status, headers, body), as soon as
    /// it has arrived, even if notarization fails afterwards.
    #[arg(long)]
    response_out: Option<PathBuf>,
}

#[derive(Args)]
struct Net {
    #[arg(long, default_value = "127.0.0.1:7047")]
    notary: String,
    /// PEM with the vendor CA(s) (repeatable).
    #[arg(long)]
    ca: Vec<PathBuf>,
    /// `mozilla`: also trust Mozilla's root program (real vendors).
    #[arg(long, value_parser = ["mozilla"])]
    roots: Option<String>,
    /// Reach vendors through this HTTP CONNECT proxy, e.g. http://127.0.0.1:3128. Hosts pinned
    /// with --resolve are always dialled directly; the notary never goes through the proxy.
    #[arg(long, env = "FERMATA_UPSTREAM_PROXY")]
    upstream_proxy: Option<String>,
    /// `host:port=ip:port`, like curl --resolve (repeatable).
    #[arg(long)]
    resolve: Vec<String>,
    /// Attempts in all. Only an attempt that failed in MPC setup, before the seller was
    /// contacted, is retried.
    #[arg(long, default_value_t = 3)]
    attempts: u32,
    /// Bound on MPC setup with the notary (healthy: 1–2 s; a stalled one never finishes).
    #[arg(long, default_value_t = 10)]
    setup_timeout_secs: u64,
    /// Bound on a whole attempt. Past setup it is never retried, so it is generous.
    #[arg(long, default_value_t = 120)]
    attempt_timeout_secs: u64,
    #[arg(long, default_value_t = 4096)]
    max_sent: usize,
    #[arg(long, default_value_t = 16384)]
    max_recv: usize,
}

impl Net {
    fn resolve_map(&self) -> Result<HashMap<String, String>> {
        self.resolve
            .iter()
            .map(|r| {
                r.split_once('=')
                    .map(|(a, b)| (a.to_string(), b.to_string()))
                    .context("--resolve must be host:port=ip:port")
            })
            .collect()
    }
}

fn parse_headers(lines: impl IntoIterator<Item = String>) -> Result<Vec<(String, String)>> {
    lines
        .into_iter()
        .filter(|l| !l.trim().is_empty())
        .map(|h| {
            h.split_once(':')
                .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
                .filter(|(k, _)| !k.is_empty())
                .context("header must be `name: value`")
        })
        .collect()
}

/// Everything `prove` needs, read and checked before any socket is opened.
fn prove_request(
    net: &Net,
    url: &str,
    method: &str,
    headers: &[String],
    headers_from: Option<&str>,
    body: &str,
) -> Result<ProveRequest> {
    let (origin, target) = split_url(url)?;
    let authority = format!("{}:{}", origin.host, origin.port);
    let body = match body.strip_prefix('@') {
        Some(path) => std::fs::read(path).with_context(|| format!("reading {path}"))?,
        None => body.as_bytes().to_vec(),
    };
    let mut all = parse_headers(headers.iter().cloned())?;
    if let Some(from) = headers_from {
        let mut text = String::new();
        if from == "-" {
            std::io::stdin().read_to_string(&mut text)?;
        } else {
            text = std::fs::read_to_string(from).with_context(|| format!("reading {from}"))?;
        }
        all.extend(parse_headers(text.lines().map(str::to_string))?);
    }
    // A host pinned with --resolve is dialled directly; anything else may use the proxy.
    let pinned = net.resolve_map()?.remove(&authority);
    let proxy = match (&pinned, &net.upstream_proxy) {
        (None, Some(url)) => Some(Proxy::parse(url)?),
        _ => None,
    };
    Ok(ProveRequest {
        notary: net.notary.clone(),
        connect: pinned.unwrap_or(authority),
        origin,
        roots: trust_roots(&net.ca, net.roots.is_some())?,
        proxy,
        method: method.to_string(),
        target,
        headers: all,
        body,
        max_sent: net.max_sent,
        max_recv: net.max_recv,
        redact: prove::default_redactions(),
        setup_timeout: Duration::from_secs(net.setup_timeout_secs),
    })
}

fn write_private(path: &std::path::Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write as _;
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut f = options
        .open(path)
        .with_context(|| format!("writing {}", path.display()))?;
    f.write_all(bytes)?;
    Ok(())
}

async fn run_prove(args: ProveArgs) -> (Value, bool) {
    let ProveArgs {
        net,
        url,
        method,
        headers,
        headers_from,
        body,
        out,
        response_out,
    } = args;
    let request = match prove_request(
        &net,
        &url,
        &method,
        &headers,
        headers_from.as_deref(),
        &body,
    ) {
        Ok(r) => r,
        Err(e) => {
            return (
                json!({ "ok": false, "phase": Phase::Setup, "attempts": 0, "error": format!("{e:#}") }),
                false,
            );
        }
    };
    let progress = Arc::new(Progress::default());
    let result = prove::prove(
        &request,
        &progress,
        net.attempts,
        Duration::from_secs(net.attempt_timeout_secs),
    )
    .await;

    let mut v = match &result {
        Ok(output) => {
            let mut v = serde_json::to_value(output).unwrap_or_default();
            v["ok"] = json!(true);
            v
        }
        Err(failure) => json!({
            "ok": false,
            "phase": failure.phase,
            "attempts": failure.attempts,
            "proveMs": failure.prove_ms,
            "error": prove::describe(&failure.error),
        }),
    };
    // The response first: a paid call whose notarization failed still has its answer.
    if let Some(captured) = progress.response() {
        v["status"] = json!(captured.status);
        v["latencyMs"] = json!(captured.latency_ms);
        v["responseSha256"] = json!(sha256_hex(&captured.body));
        if let Some(path) = &response_out {
            let doc = json!({
                "status": captured.status,
                "headers": captured.headers,
                "bodyBase64": base64::engine::general_purpose::STANDARD.encode(&captured.body),
                "bodyError": captured.body_error,
                "latencyMs": captured.latency_ms,
            });
            match write_private(path, doc.to_string().as_bytes()) {
                Ok(()) => v["responseOut"] = json!(path),
                Err(e) => v["responseOutError"] = json!(format!("{e:#}")),
            }
        }
    }
    let mut ok = false;
    if let Ok(output) = &result {
        match write_private(&out, &output.presentation) {
            Ok(()) => {
                v["out"] = json!(out);
                v["presentationSha256"] = json!(sha256_hex(&output.presentation));
                ok = true;
            }
            Err(e) => {
                v["ok"] = json!(false);
                v["error"] = json!(format!("presentation not written: {e:#}"));
            }
        }
    }
    (v, ok)
}

fn run_verify(
    presentation: &std::path::Path,
    ca: &[PathBuf],
    mozilla: bool,
    notary_key: Option<&str>,
    body_out: Option<&std::path::Path>,
) -> Result<Value> {
    let bytes = std::fs::read(presentation)
        .with_context(|| format!("reading {}", presentation.display()))?;
    let roots = trust_roots(ca, mozilla)?;
    let fail = |e: verify::VerifyError| json!({ "ok": false, "check": e.check, "error": e.detail });
    let v = match verify::verify_presentation(&bytes, &roots) {
        Ok(v) => v,
        Err(e) => return Ok(fail(e)),
    };
    if let Some(expected) = notary_key {
        let expected = hex::decode(expected.trim().trim_start_matches("0x"))
            .context("--notary-key is not hex")?;
        if let Err(e) = verify::check_notary(&v, &expected) {
            return Ok(fail(e));
        }
    }
    let origin = match v.origin() {
        Ok(o) => o,
        Err(e) => return Ok(fail(e)),
    };
    let (status, response_sha256, response_error) = match &v.response {
        Ok(r) => (Some(r.status), Some(sha256_hex(&r.body)), None),
        Err(e) => (None, None, Some(e.clone())),
    };
    if let (Some(path), Ok(r)) = (body_out, &v.response) {
        write_private(path, &r.body)?;
    }
    Ok(json!({
        "ok": true,
        "presentationSha256": v.presentation_sha256,
        "notaryKey": to_hex(&v.notary_key),
        "serverName": v.server_name,
        "origin": format!("https://{}", origin.host_header()),
        "time": v.time,
        "method": v.request.method,
        "target": v.request.target,
        "requestBodySha256": sha256_hex(&v.request.body),
        "status": status,
        "responseSha256": response_sha256,
        "responseError": response_error,
        "lenSent": v.sent.len(),
        "lenReceived": v.received.len(),
        "redactedRanges": v.redacted,
        "hiddenHeaders": verify::hidden_headers(&v),
    }))
}

fn keygen(out: &std::path::Path) -> Result<Value> {
    ensure!(
        !out.exists(),
        "{} exists; refusing to overwrite a notary key",
        out.display()
    );
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut key = [0u8; 32];
    loop {
        std::fs::File::open("/dev/urandom")?.read_exact(&mut key)?;
        if notary::public_key(&key).is_ok() {
            break;
        }
    }
    use std::io::Write as _;
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    writeln!(options.open(out)?, "{}", hex::encode(key))?;
    public_key_json(&key)
}

fn public_key_json(key: &[u8; 32]) -> Result<Value> {
    let public = notary::public_key(key)?;
    Ok(json!({
        "notaryKey": to_hex(&public),
        "format": "secp256k1 public key, compressed SEC1 (33 bytes), hex",
        "signatureAlgorithm": "SECP256K1ETH",
    }))
}

#[tokio::main(flavor = "multi_thread")]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,tlsn=warn,mpz=warn,tlsn_mpc_tls=warn".into()),
        )
        .with_writer(std::io::stderr)
        .init();
    match Cli::parse().cmd {
        Cmd::Notary {
            listen,
            ca,
            roots,
            key_file,
            key,
            timeout_secs,
        } => {
            let key = match (key_file, key) {
                (Some(path), _) => key_from_file(&path)?,
                (None, Some(hex)) => parse_hex32(&hex).context("NOTARY_PRIVATE_KEY")?,
                (None, None) => bail!("pass --key-file (or set NOTARY_PRIVATE_KEY)"),
            };
            let mut v = public_key_json(&key)?;
            v["listen"] = json!(listen);
            println!("{v}");
            let listener = TcpListener::bind(&listen).await?;
            notary::run(
                listener,
                trust_roots(&ca, roots.is_some())?,
                key,
                Duration::from_secs(timeout_secs),
            )
            .await
        }
        Cmd::Prove(args) => {
            let (v, ok) = run_prove(args).await;
            println!("{}", serde_json::to_string_pretty(&v)?);
            std::process::exit(if ok { 0 } else { 3 });
        }
        Cmd::Verify {
            presentation,
            offline,
            ca,
            roots,
            notary_key,
            any_notary,
            body_out,
        } => {
            ensure!(offline, "only `verify --offline` is kept in this build");
            ensure!(
                notary_key.is_some() || any_notary,
                "pass --notary-key <published key> (or --any-notary to inspect)"
            );
            let v = run_verify(
                &presentation,
                &ca,
                roots.is_some(),
                notary_key.as_deref(),
                body_out.as_deref(),
            )?;
            println!("{}", serde_json::to_string_pretty(&v)?);
            if v["ok"] != json!(true) {
                std::process::exit(4);
            }
            Ok(())
        }
        Cmd::Keygen { out } => {
            println!("{}", keygen(&out)?);
            Ok(())
        }
        Cmd::Pubkey { key_file } => {
            println!("{}", public_key_json(&key_from_file(&key_file)?)?);
            Ok(())
        }
    }
}
