//! Prover: one MPC-TLS session to the vendor through our notary, producing a presentation.
//!
//! Ported from the Milestone S spike (itself from WebProof `notarize.rs`/`present.rs`, Apache-2.0,
//! and the upstream `attestation` example at tlsn v0.1.0-alpha.15). Fermata specifics:
//! * the request carries `Host` (from the origin);
//! * commitments are raw byte ranges (no tlsn-formats), so a malformed response is still provable;
//! * disclosure: everything is revealed except the *values* of the `REDACTED_HEADERS` (only hash
//!   commitments exist at this tag, and a revealed range must be covered by committed ranges, so
//!   the sent transcript is committed in pieces around them);
//! * attestations are signed with SECP256K1ETH;
//! * each attempt has a timeout (an MPC session occasionally deadlocks) and may be retried (see
//!   below for when).
//!
//! Copied from fermata-stellar `apps/attestor/src/prove.rs` @ c5d99a52
//! (github.com/bilgin-kocak/fermata-stellar, Apache-2.0), itself from Fermata
//! `apps/attestor/src/prove.rs` @ d7cc642. The MPC-TLS session, commitments, disclosure and
//! presentation are unchanged. Changed for paid x402 calls (Fermata Verify M4):
//! * the values of `X-PAYMENT` (x402 v1) and `PAYMENT-SIGNATURE` (v2) are redacted too;
//! * no `X-Fermata-Call` header (there is no escrow hold to bind to) and no default
//!   `User-Agent`: the request carries only the caller's headers, plus `Host`,
//!   `Accept-Encoding: identity` (so the body in the transcript is readable) and
//!   `Connection: close`, in the order Node's fetch uses, so a seller sees the same headers
//!   whether a call was proved or not (except `Connection`);
//! * **never pay twice**: an attempt is retried only while it is still in MPC setup with the
//!   notary, before the seller is contacted. Once the seller's socket is open no attempt is
//!   retried, and `Phase` records whether any TLS application data (the paid request) was written
//!   to it, so the caller knows whether the signed request may have reached the seller;
//! * the response, as the prover's HTTP client read it, is kept in `Progress` as soon as it has
//!   arrived, so a paid call whose notarization fails afterwards still has its answer.

use std::{future::IntoFuture, ops::Range, time::Duration, time::Instant};

use anyhow::{Context, Result, anyhow, bail};
use futures::io::{AsyncReadExt as _, AsyncWriteExt as _};
use http_body_util::{BodyExt, Full};
use hyper::{Request, body::Bytes};
use hyper_util::rt::TokioIo;
use serde::Serialize;
use tokio::net::TcpStream;
use tokio_util::compat::{FuturesAsyncReadCompatExt, TokioAsyncReadCompatExt};
use tracing::{info, warn};

use tlsn::{
    Session,
    attestation::{
        Attestation, CryptoProvider,
        presentation::Presentation,
        request::{Request as AttestationRequest, RequestConfig},
        signing::SignatureAlgId,
    },
    config::{
        prove::ProveConfig, prover::ProverConfig, tls::TlsClientConfig,
        tls_commit::mpc::MpcTlsConfig,
    },
    connection::{HandshakeData, ServerName},
    prover::ProverOutput,
    transcript::TranscriptCommitConfig,
    webpki::{CertificateDer, RootCertStore},
};

use crate::origin::{Origin, to_hex};

/// Request headers whose values are never revealed in a presentation: credentials, and the x402
/// payment headers (`X-PAYMENT` in x402 v1, `PAYMENT-SIGNATURE` in v2), which carry a signed
/// payment authorization.
pub const REDACTED_HEADERS: [&str; 5] = [
    "authorization",
    "cookie",
    "proxy-authorization",
    "x-payment",
    "payment-signature",
];
/// Headers the prover sets itself; caller-supplied copies are dropped.
const RESERVED_HEADERS: [&str; 4] = ["host", "connection", "content-length", "accept-encoding"];

/// How far an attempt got. Only `Setup` failures are retried.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// MPC setup with the notary; the seller has not been contacted.
    Setup = 0,
    /// The seller's socket was opened (TCP, the TLS handshake), but no application data was
    /// written to it: the request has not left the prover.
    Handshake = 1,
    /// TLS application data was written to the seller: the request may have reached it.
    Sent = 2,
}

/// The response as the prover's HTTP client read it (before notarization).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedResponse {
    pub status: u16,
    /// Header names lower-cased, in the order received.
    pub headers: Vec<(String, String)>,
    #[serde(skip)]
    pub body: Vec<u8>,
    /// Set when the body stopped early (the bytes that arrived are in `body`).
    pub body_error: Option<String>,
    /// From handing the request to the HTTP client to the end of the body.
    pub latency_ms: u128,
}

/// Shared between the attempts of one `prove` and the sockets they open.
#[derive(Debug, Default)]
pub struct Progress {
    phase: std::sync::atomic::AtomicU8,
    response: std::sync::Mutex<Option<CapturedResponse>>,
}

impl Progress {
    pub fn advance(&self, phase: Phase) {
        self.phase
            .fetch_max(phase as u8, std::sync::atomic::Ordering::SeqCst);
    }

    pub fn phase(&self) -> Phase {
        match self.phase.load(std::sync::atomic::Ordering::SeqCst) {
            0 => Phase::Setup,
            1 => Phase::Handshake,
            _ => Phase::Sent,
        }
    }

    pub fn response(&self) -> Option<CapturedResponse> {
        self.response.lock().unwrap().clone()
    }
}

#[derive(Clone, Debug)]
pub struct ProveRequest {
    /// Notary TCP address, `host:port`.
    pub notary: String,
    /// Vendor TCP address to dial, `host:port` (lets `vendor.fermata.test` resolve to 127.0.0.1).
    pub connect: String,
    /// Registered origin; gives the TLS server name and the `Host` header.
    pub origin: Origin,
    /// Trust roots for the vendor's certificate.
    pub roots: Vec<CertificateDer>,
    pub method: String,
    /// Origin-form request target, e.g. `/v1/quote?symbol=BTC-USD`.
    pub target: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub max_sent: usize,
    pub max_recv: usize,
    /// Headers whose values stay hidden; `REDACTED_HEADERS` in production. (The verifier rejects any
    /// hiding outside `REDACTED_HEADERS`; tests use this to prove that.)
    pub redact: Vec<String>,
    /// Bound on MPC setup (healthy: < 1 s here).
    pub setup_timeout: Duration,
    /// Reach the vendor through this HTTP CONNECT proxy (the notary connection never is).
    pub proxy: Option<crate::tunnel::Proxy>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProveOutput {
    #[serde(skip)]
    pub presentation: Vec<u8>,
    /// HTTP status as the prover's client saw it (None if the response head never arrived).
    pub status: Option<u16>,
    pub len_sent: usize,
    pub len_received: usize,
    pub redacted_ranges: Vec<(usize, usize)>,
    pub notary_key: String,
    /// MPC-TLS traffic between prover and notary for this session.
    pub notary_bytes: NotaryBytes,
    pub presentation_bytes: usize,
    pub attempts: u32,
    /// Wall-clock time including failed attempts.
    pub prove_ms: u128,
    pub phase: Phase,
}

/// A `prove` that produced no presentation.
#[derive(Debug)]
pub struct ProveFailure {
    pub error: anyhow::Error,
    /// How far the last attempt got: `Sent` means the paid request may have reached the seller.
    pub phase: Phase,
    pub attempts: u32,
    pub prove_ms: u128,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct NotaryBytes {
    pub sent: u64,
    pub received: u64,
}

/// Runs `prove_once` up to `attempts` times, each bounded by `timeout`, and retries only an
/// attempt that failed in `Phase::Setup` (before the seller was contacted). The request, its
/// headers and so its signed payment authorization are the same in every attempt.
pub async fn prove(
    req: &ProveRequest,
    progress: &std::sync::Arc<Progress>,
    attempts: u32,
    timeout: Duration,
) -> Result<ProveOutput, ProveFailure> {
    let t0 = Instant::now();
    let result = retry_in_setup(
        attempts,
        || progress.phase(),
        |attempt| async move {
            match tokio::time::timeout(timeout, prove_once(req, progress)).await {
                Ok(Ok(out)) => Ok(out),
                Ok(Err(e)) => Err(e.context(format!("prove attempt {attempt}"))),
                Err(_) => Err(anyhow!(
                    "prove attempt {attempt} timed out after {timeout:?}"
                )),
            }
        },
    )
    .await;
    let prove_ms = t0.elapsed().as_millis();
    match result {
        (Ok(mut out), attempts) => {
            out.attempts = attempts;
            out.prove_ms = prove_ms;
            out.phase = progress.phase();
            Ok(out)
        }
        (Err(error), attempts) => Err(ProveFailure {
            error,
            phase: progress.phase(),
            attempts,
            prove_ms,
        }),
    }
}

/// Calls `attempt(1)`, `attempt(2)`, … until one succeeds, `attempts` are used up, or one fails
/// with `phase()` past `Setup`: from then on the seller has been contacted, and an attempt is
/// never repeated. Returns the last result and the number of attempts made.
pub async fn retry_in_setup<T, F, Fut>(
    attempts: u32,
    phase: impl Fn() -> Phase,
    mut attempt: F,
) -> (Result<T>, u32)
where
    F: FnMut(u32) -> Fut,
    Fut: std::future::Future<Output = Result<T>>,
{
    let attempts = attempts.max(1);
    let mut n = 0;
    loop {
        n += 1;
        match attempt(n).await {
            Ok(out) => return (Ok(out), n),
            Err(e) => {
                warn!("{e:#}");
                if n >= attempts || phase() != Phase::Setup {
                    return (Err(e), n);
                }
            }
        }
    }
}

/// An error and its causes, each cause given once (tlsn's messages often repeat their source).
pub fn describe(error: &anyhow::Error) -> String {
    let mut out: Vec<String> = Vec::new();
    for cause in error.chain() {
        let text = cause.to_string();
        if !out.iter().any(|seen| seen.contains(&text)) {
            out.push(text);
        }
    }
    out.join(": ")
}

pub fn default_redactions() -> Vec<String> {
    REDACTED_HEADERS.iter().map(|h| h.to_string()).collect()
}

/// Byte ranges of the values of the `names` headers in a raw HTTP request head.
pub fn redaction_ranges(sent: &[u8], names: &[impl AsRef<str>]) -> Result<Vec<Range<usize>>> {
    let mut hdrs = [httparse::EMPTY_HEADER; 64];
    let mut req = httparse::Request::new(&mut hdrs);
    req.parse(sent)
        .context("sent transcript is not an HTTP request")?;
    let base = sent.as_ptr() as usize;
    let mut out = Vec::new();
    for h in req.headers.iter() {
        if names
            .iter()
            .any(|n| h.name.eq_ignore_ascii_case(n.as_ref()))
            && !h.value.is_empty()
        {
            let start = h.value.as_ptr() as usize - base;
            out.push(start..start + h.value.len());
        }
    }
    out.sort_by_key(|r| r.start);
    Ok(out)
}

/// `0..len` minus `holes` (sorted, non-overlapping).
pub fn complement(len: usize, holes: &[Range<usize>]) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut at = 0;
    for h in holes {
        if h.start > at {
            out.push(at..h.start);
        }
        at = at.max(h.end);
    }
    if at < len {
        out.push(at..len);
    }
    out
}

/// Counts the bytes a socket reads and writes (the MPC traffic between prover and notary).
struct Counting<T> {
    inner: T,
    read: std::sync::Arc<std::sync::atomic::AtomicU64>,
    written: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

impl<T: tokio::io::AsyncRead + Unpin> tokio::io::AsyncRead for Counting<T> {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let r = std::pin::Pin::new(&mut self.inner).poll_read(cx, buf);
        let n = (buf.filled().len() - before) as u64;
        self.read.fetch_add(n, std::sync::atomic::Ordering::Relaxed);
        r
    }
}

impl<T: tokio::io::AsyncWrite + Unpin> tokio::io::AsyncWrite for Counting<T> {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        let r = std::pin::Pin::new(&mut self.inner).poll_write(cx, buf);
        if let std::task::Poll::Ready(Ok(n)) = &r {
            self.written
                .fetch_add(*n as u64, std::sync::atomic::Ordering::Relaxed);
        }
        r
    }
    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// Scans the TLS records a client writes, to tell whether any application data was written.
///
/// A record is a 5-byte header (content type, version, length) and a body. Content type 23 is
/// application data; 20–22 are the handshake, alerts and change-cipher-spec. Anything else, or
/// bytes that are not TLS framing, counts as application data (the conservative answer).
#[derive(Clone, Copy, Debug, Default)]
pub struct RecordScan {
    header: [u8; 5],
    have: usize,
    remaining: usize,
}

const APPLICATION_DATA: u8 = 23;

impl RecordScan {
    /// Consumes `bytes`; true if any of them belongs to an application-data (or unknown) record.
    pub fn feed(&mut self, mut bytes: &[u8]) -> bool {
        let mut app = false;
        while !bytes.is_empty() {
            if self.remaining > 0 {
                let take = self.remaining.min(bytes.len());
                app |= self.header[0] == APPLICATION_DATA;
                self.remaining -= take;
                bytes = &bytes[take..];
                continue;
            }
            let take = (5 - self.have).min(bytes.len());
            self.header[self.have..self.have + take].copy_from_slice(&bytes[..take]);
            self.have += take;
            bytes = &bytes[take..];
            app |= !matches!(self.header[0], 20..=22);
            if self.have == 5 {
                self.remaining = u16::from_be_bytes([self.header[3], self.header[4]]) as usize;
                self.have = 0;
            }
        }
        app
    }
}

/// The seller's socket: marks `Phase::Sent` before any application-data byte is written to it.
struct SellerSocket<T> {
    inner: T,
    scan: RecordScan,
    progress: std::sync::Arc<Progress>,
}

impl<T: tokio::io::AsyncRead + Unpin> tokio::io::AsyncRead for SellerSocket<T> {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl<T: tokio::io::AsyncWrite + Unpin> tokio::io::AsyncWrite for SellerSocket<T> {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        // Judge the whole buffer before writing any of it, so the phase is never behind the wire.
        let mut ahead = self.scan;
        if ahead.feed(buf) {
            self.progress.advance(Phase::Sent);
        }
        let r = std::pin::Pin::new(&mut self.inner).poll_write(cx, buf);
        if let std::task::Poll::Ready(Ok(n)) = &r {
            let n = *n;
            self.scan.feed(&buf[..n]);
        }
        r
    }
    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// Aborts a spawned task when dropped, so a timed-out attempt stops its MPC work instead of
/// competing with the retry for CPU.
struct AbortOnDrop<T>(tokio::task::JoinHandle<T>);

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Sends the request and reads the whole response, keeping it in `progress`. Returns the status,
/// or None when no parseable response head arrived.
async fn exchange<B>(
    sender: &mut hyper::client::conn::http1::SendRequest<B>,
    request: Request<B>,
    progress: &Progress,
) -> Option<u16>
where
    B: hyper::body::Body + 'static,
    B::Data: Send,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let sent_at = Instant::now();
    let response = match sender.send_request(request).await {
        Ok(response) => response,
        Err(e) => {
            warn!("no parseable response head: {e}");
            return None;
        }
    };
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .map(|(k, v)| {
            (
                k.as_str().to_string(),
                String::from_utf8_lossy(v.as_bytes()).to_string(),
            )
        })
        .collect();
    // A body read error (server cut the connection) is fine: the bytes that did arrive are in the
    // transcript, and in the captured response.
    let mut body = response.into_body();
    let (mut bytes, mut body_error) = (Vec::new(), None);
    while let Some(frame) = body.frame().await {
        match frame {
            Ok(frame) => {
                if let Some(data) = frame.data_ref() {
                    bytes.extend_from_slice(data);
                }
            }
            Err(e) => {
                warn!("response body read error: {e}");
                body_error = Some(e.to_string());
                break;
            }
        }
    }
    *progress.response.lock().unwrap() = Some(CapturedResponse {
        status,
        headers,
        body: bytes,
        body_error,
        latency_ms: sent_at.elapsed().as_millis(),
    });
    Some(status)
}

pub async fn prove_once(
    req: &ProveRequest,
    progress: &std::sync::Arc<Progress>,
) -> Result<ProveOutput> {
    let server_name = ServerName::Dns(req.origin.host.as_str().try_into()?);

    let notary_socket = TcpStream::connect(&req.notary)
        .await
        .with_context(|| format!("connecting to notary {}", req.notary))?;
    notary_socket.set_nodelay(true)?;
    let (bytes_read, bytes_written) = (std::sync::Arc::default(), std::sync::Arc::default());
    let counted = Counting {
        inner: notary_socket,
        read: std::sync::Arc::clone(&bytes_read),
        written: std::sync::Arc::clone(&bytes_written),
    };
    let (driver, mut handle) = Session::new(counted.compat()).split();
    let mut driver_task = AbortOnDrop(tokio::spawn(driver));

    let tls_config = TlsClientConfig::builder()
        .server_name(server_name.clone())
        .root_store(RootCertStore {
            roots: req.roots.clone(),
        })
        .build()?;
    // MPC setup occasionally stalls (≈ 5 % of sessions on a 4-vCPU box, inside tlsn/mpz). It happens
    // before the vendor is contacted, so the caller can retry without side effects; a separate,
    // shorter bound keeps the cost of a stall low.
    let setup = handle.new_prover(ProverConfig::builder().build()?)?.commit(
        MpcTlsConfig::builder()
            .max_sent_data(req.max_sent)
            .max_recv_data(req.max_recv)
            .build()?,
    );
    let prover = tokio::time::timeout(req.setup_timeout, setup)
        .await
        .map_err(|_| {
            anyhow!(
                "MPC setup stalled for {:?} (vendor not contacted)",
                req.setup_timeout
            )
        })??;
    // From here on the seller is contacted, and this attempt is never repeated.
    progress.advance(Phase::Handshake);
    let server_socket = match &req.proxy {
        Some(proxy) => crate::tunnel::connect(proxy, &req.connect).await?,
        None => TcpStream::connect(&req.connect)
            .await
            .with_context(|| format!("connecting to vendor {}", req.connect))?,
    };
    server_socket.set_nodelay(true)?;
    let server_socket = SellerSocket {
        inner: server_socket,
        scan: RecordScan::default(),
        progress: std::sync::Arc::clone(progress),
    };
    let (tls_connection, prover) = prover.connect(tls_config, server_socket.compat())?;
    let mut prover_task = AbortOnDrop(tokio::spawn(prover.into_future()));

    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(tls_connection.compat())).await?;
    let _connection = AbortOnDrop(tokio::spawn(connection));

    // Header order follows Node's fetch (host, connection, the caller's headers in their order,
    // accept-encoding where the caller put it or else last), so a seller sees the same order
    // whether a paid call was proved or not. `connection: close` is the one header that differs.
    let mut builder = Request::builder()
        .method(req.method.to_ascii_uppercase().as_str())
        .uri(&req.target)
        .header("host", req.origin.host_header())
        .header("connection", "close");
    let mut encoding_set = false;
    for (k, v) in &req.headers {
        if k.eq_ignore_ascii_case("accept-encoding") {
            if !encoding_set {
                builder = builder.header("accept-encoding", "identity");
                encoding_set = true;
            }
        } else if !RESERVED_HEADERS.iter().any(|r| k.eq_ignore_ascii_case(r)) {
            builder = builder.header(k.as_str(), v.as_str());
        }
    }
    if !encoding_set {
        builder = builder.header("accept-encoding", "identity");
    }
    let request = builder.body(Full::new(Bytes::from(req.body.clone())))?;
    let exchange = exchange(&mut sender, request, progress);
    tokio::pin!(exchange);
    // When the TLS session fails (a fatal alert such as protocol_version, a record past
    // `max_recv`), the prover task ends with the error but the HTTP client is left waiting on a
    // connection that never closes. So the wait for the response also watches the prover task,
    // and its error ends the attempt at once (after a short grace for bytes already received).
    let (status, mut prover) = tokio::select! {
        biased;
        status = &mut exchange => (status, (&mut prover_task.0).await??),
        joined = &mut prover_task.0 => match joined {
            Ok(Ok(prover)) => (exchange.await, prover),
            failed => {
                let _ = tokio::time::timeout(Duration::from_secs(2), &mut exchange).await;
                return Err(match failed {
                    Ok(Err(e)) => anyhow::Error::from(e).context("TLS session failed"),
                    Err(e) => anyhow::Error::from(e).context("prover task failed"),
                    Ok(Ok(_)) => unreachable!(),
                });
            }
        },
    };
    let len_sent = prover.transcript().sent().len();
    let len_recv = prover.transcript().received().len();
    if len_recv == 0 {
        bail!("vendor sent no application data: nothing to prove");
    }
    let holes = redaction_ranges(prover.transcript().sent(), &req.redact)?;
    let sent_pieces = complement(len_sent, &holes);

    let mut builder = TranscriptCommitConfig::builder(prover.transcript());
    for r in &sent_pieces {
        builder.commit_sent(r.clone())?;
    }
    builder.commit_recv(0..len_recv)?;
    let transcript_commit = builder.build()?;

    let mut builder = RequestConfig::builder();
    builder.signature_alg(SignatureAlgId::SECP256K1ETH);
    builder.transcript_commit(transcript_commit);
    let request_config = builder.build()?;

    let mut builder = ProveConfig::builder(prover.transcript());
    if let Some(config) = request_config.transcript_commit() {
        builder.transcript_commit(config.clone());
    }
    let ProverOutput {
        transcript_commitments,
        transcript_secrets,
        ..
    } = prover.prove(&builder.build()?).await?;

    let transcript = prover.transcript().clone();
    let tls_transcript = prover.tls_transcript().clone();
    prover.close().await?;

    let mut builder = AttestationRequest::builder(&request_config);
    builder
        .server_name(server_name)
        .handshake_data(HandshakeData {
            certs: tls_transcript
                .server_cert_chain()
                .context("server cert chain")?
                .to_vec(),
            sig: tls_transcript
                .server_signature()
                .context("server signature")?
                .clone(),
            binding: tls_transcript.certificate_binding().clone(),
        })
        .transcript(transcript)
        .transcript_commitments(transcript_secrets, transcript_commitments);
    let (attestation_request, secrets) = builder.build(&CryptoProvider::default())?;

    handle.close();
    let mut socket = (&mut driver_task.0).await??;
    socket
        .write_all(&bincode::serialize(&attestation_request)?)
        .await?;
    socket.close().await?;
    let mut attestation_bytes = Vec::new();
    socket.read_to_end(&mut attestation_bytes).await?;
    let attestation: Attestation =
        bincode::deserialize(&attestation_bytes).context("notary returned no attestation")?;
    attestation_request.validate(&attestation, &CryptoProvider::default())?;

    let mut builder = secrets.transcript_proof_builder();
    for r in &sent_pieces {
        builder.reveal_sent(r.clone())?;
    }
    builder.reveal_recv(0..len_recv)?;
    let transcript_proof = builder.build()?;
    let provider = CryptoProvider::default();
    let mut builder = attestation.presentation_builder(&provider);
    builder
        .identity_proof(secrets.identity_proof())
        .transcript_proof(transcript_proof);
    let presentation: Presentation = builder.build()?;
    let bytes = bincode::serialize(&presentation)?;
    info!(
        "presentation {} bytes (sent {len_sent}, received {len_recv}, {} redacted ranges)",
        bytes.len(),
        holes.len()
    );

    Ok(ProveOutput {
        presentation_bytes: bytes.len(),
        presentation: bytes,
        status,
        len_sent,
        len_received: len_recv,
        redacted_ranges: holes.iter().map(|r| (r.start, r.end)).collect(),
        notary_key: to_hex(&attestation.body.verifying_key().data),
        notary_bytes: NotaryBytes {
            sent: bytes_written.load(std::sync::atomic::Ordering::Relaxed),
            received: bytes_read.load(std::sync::atomic::Ordering::Relaxed),
        },
        attempts: 1,
        prove_ms: 0,
        phase: progress.phase(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_auth_values_and_complement() {
        let req = b"GET /v1/quote HTTP/1.1\r\nhost: v.test\r\nAuthorization: Bearer abc\r\ncookie: a=1\r\nx: y\r\n\r\n";
        let holes = redaction_ranges(req, &default_redactions()).unwrap();
        assert_eq!(
            holes.iter().map(|r| &req[r.clone()]).collect::<Vec<_>>(),
            vec![&b"Bearer abc"[..], &b"a=1"[..]]
        );
        let pieces = complement(req.len(), &holes);
        let joined: Vec<u8> = pieces
            .iter()
            .flat_map(|r| req[r.clone()].to_vec())
            .collect();
        assert_eq!(joined.len() + 10 + 3, req.len());
        assert_eq!(complement(5, &[]), vec![0..5]);
        let everything = vec![Range { start: 0, end: 5 }];
        assert_eq!(complement(5, &everything), Vec::<Range<usize>>::new());
    }

    #[test]
    fn redacts_both_x402_payment_headers_in_any_case() {
        let req = b"POST /answer HTTP/1.1\r\nhost: m.test\r\nPayment-Signature: eyJzaWc\r\nX-PAYMENT: eyJ2MQ\r\nx-other: keep\r\n\r\n{}";
        let holes = redaction_ranges(req, &default_redactions()).unwrap();
        assert_eq!(
            holes.iter().map(|r| &req[r.clone()]).collect::<Vec<_>>(),
            vec![&b"eyJzaWc"[..], &b"eyJ2MQ"[..]]
        );
    }

    fn record(typ: u8, len: usize) -> Vec<u8> {
        let mut r = vec![typ, 3, 3, (len >> 8) as u8, len as u8];
        r.extend(std::iter::repeat_n(0xAA, len));
        r
    }

    #[test]
    fn record_scan_flags_only_application_data() {
        let mut scan = RecordScan::default();
        // ClientHello, ChangeCipherSpec, encrypted Finished (a handshake record), an alert.
        let handshake = [
            record(22, 300),
            record(20, 1),
            record(22, 40),
            record(21, 2),
        ]
        .concat();
        assert!(!scan.feed(&handshake));
        // Split anywhere, including inside a header, it stays clean.
        let mut split = RecordScan::default();
        for chunk in handshake.chunks(3) {
            assert!(!split.feed(chunk));
        }
        // The request: an application-data record, flagged from its first header byte on.
        let app = record(23, 100);
        assert!(scan.clone().feed(&app[..1]));
        assert!(scan.feed(&app));
        // Not TLS at all: conservative.
        assert!(RecordScan::default().feed(b"GET / HTTP/1.1\r\n"));
    }

    #[tokio::test]
    async fn retries_only_in_setup() {
        use std::sync::atomic::{AtomicU8, Ordering};
        // Fails in setup twice, then succeeds: three attempts.
        let calls = AtomicU8::new(0);
        let (r, n) = retry_in_setup(
            3,
            || Phase::Setup,
            |_| async {
                if calls.fetch_add(1, Ordering::SeqCst) < 2 {
                    Err(anyhow!("setup stalled"))
                } else {
                    Ok(7)
                }
            },
        )
        .await;
        assert_eq!((r.unwrap(), n), (7, 3));
        // A failure once the seller is contacted is final, sent or not.
        for phase in [Phase::Handshake, Phase::Sent] {
            let calls = AtomicU8::new(0);
            let (r, n) = retry_in_setup(
                3,
                || phase,
                |_| async {
                    calls.fetch_add(1, Ordering::SeqCst);
                    Err::<(), _>(anyhow!("failed"))
                },
            )
            .await;
            assert!(r.is_err());
            assert_eq!((n, calls.load(Ordering::SeqCst)), (1, 1));
        }
        // attempts = 0 still makes one attempt.
        let (_, n) =
            retry_in_setup(0, || Phase::Setup, |_| async { Err::<(), _>(anyhow!("x")) }).await;
        assert_eq!(n, 1);
    }

    #[test]
    fn describes_each_cause_once() {
        let e = anyhow!("received fatal alert: ProtocolVersion")
            .context("internal error caused by: received fatal alert: ProtocolVersion")
            .context("TLS session failed");
        assert_eq!(
            describe(&e),
            "TLS session failed: internal error caused by: received fatal alert: ProtocolVersion"
        );
    }

    #[test]
    fn progress_only_moves_forward() {
        let p = Progress::default();
        assert_eq!(p.phase(), Phase::Setup);
        p.advance(Phase::Sent);
        p.advance(Phase::Handshake);
        assert_eq!(p.phase(), Phase::Sent);
    }
}
