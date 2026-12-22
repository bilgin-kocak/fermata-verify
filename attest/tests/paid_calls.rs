//! Integration test: real MPC-TLS sessions through a notary process against a local TLS seller
//! (`tests/fixtures/seller.mjs`), driven through the `prove` and `verify` commands the buyer runs.
//! It checks the two M4 safety rules end to end: a paid request reaches the seller at most once,
//! and a session that cannot complete says whether the request left.
//!
//!   cargo test --release -- --ignored --nocapture     (needs node and openssl on PATH)
//!
//! The process helpers (`Proc`, `free_port`, `wait_port`, a notary in its own process) follow
//! fermata-stellar `apps/attestor/tests/attest.rs` @ c5d99a52 (github.com/bilgin-kocak/fermata-stellar,
//! Apache-2.0); the cases are new.

use std::{
    io::{Read as _, Write as _},
    net::TcpListener as StdListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::Duration,
};

use serde_json::Value;

const PAYMENT: &str = "eyJ4NDAyVmVyc2lvbiI6Miwic2lnbmF0dXJlIjoiMHhkZWFkYmVlZiJ9";
const BIN: &str = env!("CARGO_BIN_EXE_fermata-attest");

struct Proc(Child);
impl Drop for Proc {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn free_port() -> u16 {
    StdListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn wait_port(port: u16) {
    for _ in 0..200 {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("nothing listening on {port}");
}

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

struct World {
    dir: PathBuf,
    notary: String,
    notary_key: String,
    _procs: Vec<Proc>,
}

/// The directory holds a test CA key and a notary key: removed when the test ends.
impl Drop for World {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl World {
    fn ca(&self) -> PathBuf {
        self.dir.join("ca.pem")
    }
}

fn world(name: &str) -> World {
    let dir = std::env::temp_dir().join(format!("attest-it-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let ok = Command::new(manifest().join("scripts/gen-test-ca.sh"))
        .arg(&dir)
        .arg("localhost")
        .stdout(Stdio::null())
        .status()
        .expect("openssl and bash on PATH");
    assert!(ok.success());
    let key_file = dir.join("notary.key");
    let out = Command::new(BIN)
        .args(["keygen", "--out"])
        .arg(&key_file)
        .output()
        .unwrap();
    assert!(out.status.success());
    let notary_key = serde_json::from_slice::<Value>(&out.stdout).unwrap()["notaryKey"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(notary_key.len(), 66, "compressed SEC1 key");
    let port = free_port();
    let notary = Proc(
        Command::new(BIN)
            .args([
                "notary",
                "--listen",
                &format!("127.0.0.1:{port}"),
                "--key-file",
            ])
            .arg(&key_file)
            .arg("--ca")
            .arg(dir.join("ca.pem"))
            .env("RUST_LOG", "error")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    wait_port(port);
    World {
        dir,
        notary: format!("127.0.0.1:{port}"),
        notary_key,
        _procs: vec![notary],
    }
}

struct Seller {
    port: u16,
    admin: u16,
    _proc: Proc,
}

fn seller(w: &World, tls13: bool) -> Seller {
    let (port, admin) = (free_port(), free_port());
    let mut cmd = Command::new("node");
    cmd.arg(manifest().join("tests/fixtures/seller.mjs"))
        .arg(&w.dir)
        .arg(port.to_string())
        .arg(admin.to_string());
    if tls13 {
        cmd.arg("tls13");
    }
    let child = cmd.stdout(Stdio::null()).spawn().expect("node on PATH");
    wait_port(port);
    wait_port(admin);
    Seller {
        port,
        admin,
        _proc: Proc(child),
    }
}

/// (all requests, paid requests) the seller has seen.
fn counts(s: &Seller) -> (u64, u64) {
    let mut c = std::net::TcpStream::connect(("127.0.0.1", s.admin)).unwrap();
    c.write_all(b"GET /count HTTP/1.0\r\n\r\n").unwrap();
    let mut text = String::new();
    c.read_to_string(&mut text).unwrap();
    let body = text.split("\r\n\r\n").nth(1).unwrap();
    let v: Value = serde_json::from_str(body).unwrap();
    (v["total"].as_u64().unwrap(), v["paid"].as_u64().unwrap())
}

struct Proved {
    json: Value,
    exit: i32,
    out: PathBuf,
    response: PathBuf,
}

/// `fermata-attest prove`, with the payment and credential headers on stdin as the buyer sends
/// them.
fn prove(w: &World, s: &Seller, path: &str, tag: &str, extra: &[&str]) -> Proved {
    let out = w.dir.join(format!("{tag}.presentation"));
    let response = w.dir.join(format!("{tag}.response.json"));
    let mut child = Command::new(BIN)
        .args(["prove", "--notary", &w.notary, "--ca"])
        .arg(w.ca())
        .args([
            "--resolve",
            &format!("localhost:{0}=127.0.0.1:{0}", s.port),
            "--url",
            &format!("https://localhost:{}{path}", s.port),
            "--method",
            "POST",
            "-H",
            "content-type: application/json",
            "--body",
            r#"{"prompt":"What was X in 2024?"}"#,
            "--headers-from",
            "-",
            "--out",
        ])
        .arg(&out)
        .arg("--response-out")
        .arg(&response)
        .args(extra)
        .env("RUST_LOG", "error")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let headers = format!(
        "Payment-Signature: {PAYMENT}\nAuthorization: Bearer sk_test_do_not_leak\nUser-Agent: node\n"
    );
    child
        .stdin
        .take()
        .unwrap()
        .write_all(headers.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    let json: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|e| {
        panic!(
            "prove printed no JSON ({e}): {}",
            String::from_utf8_lossy(&output.stderr)
        )
    });
    println!("{tag}: {json}");
    Proved {
        json,
        exit: output.status.code().unwrap_or(-1),
        out,
        response,
    }
}

fn verify(w: &World, presentation: &Path, notary_key: &str, extra: &[&str]) -> (Value, i32) {
    let output = Command::new(BIN)
        .args(["verify", "--offline"])
        .arg(presentation)
        .arg("--ca")
        .arg(w.ca())
        .args(["--notary-key", notary_key])
        .args(extra)
        .output()
        .unwrap();
    (
        serde_json::from_slice(&output.stdout).unwrap(),
        output.status.code().unwrap_or(-1),
    )
}

fn sha256_file_b64_body(response: &Path) -> String {
    let doc: Value = serde_json::from_slice(&std::fs::read(response).unwrap()).unwrap();
    let body = base64_decode(doc["bodyBase64"].as_str().unwrap());
    sha256_hex(&body)
}

fn base64_decode(s: &str) -> Vec<u8> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.decode(s).unwrap()
}

fn sha256_hex(b: &[u8]) -> String {
    fermata_attest::origin::sha256_hex(b)
}

#[test]
#[ignore = "real MPC-TLS sessions; needs node and openssl"]
fn a_paid_call_is_proved_once_and_verifies_offline() {
    let w = world("ok");
    let s = seller(&w, false);
    let p = prove(&w, &s, "/answer?q=1", "ok", &[]);
    assert_eq!(p.exit, 0);
    assert_eq!(p.json["ok"], true);
    assert_eq!(p.json["phase"], "sent");
    assert_eq!(p.json["status"], 200);
    // MPC setup occasionally stalls and is retried; only setup is, so however many attempts it
    // took, the seller saw the paid request exactly once (next).
    assert!(p.json["attempts"].as_u64().unwrap() >= 1);
    assert_eq!(
        counts(&s),
        (1, 1),
        "the seller saw the paid request exactly once"
    );

    // The presentation verifies offline against the published key and the test CA.
    let (v, code) = verify(&w, &p.out, &w.notary_key, &[]);
    assert_eq!((code, &v["ok"]), (0, &Value::Bool(true)), "{v}");
    assert_eq!(v["origin"], format!("https://localhost:{}", s.port));
    assert_eq!(v["target"], "/answer?q=1");
    assert_eq!(v["status"], 200);
    // The response the buyer scores is the response the presentation proves.
    assert_eq!(v["responseSha256"], p.json["responseSha256"]);
    assert_eq!(sha256_file_b64_body(&p.response), v["responseSha256"]);
    assert_eq!(
        v["presentationSha256"], p.json["presentationSha256"],
        "the ledger's hash is the file's"
    );
    let presentation = std::fs::read(&p.out).unwrap();
    assert_eq!(v["presentationSha256"], sha256_hex(&presentation));

    // The payment and credential values are hidden, nothing else is.
    let hidden: Vec<&str> = v["hiddenHeaders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|h| h.as_str().unwrap())
        .collect();
    assert_eq!(hidden, vec!["payment-signature", "authorization"]);
    let as_text = String::from_utf8_lossy(&presentation);
    assert!(!as_text.contains(PAYMENT), "payment header value leaked");
    assert!(
        !as_text.contains("sk_test_do_not_leak"),
        "credential leaked"
    );
    assert!(
        as_text.contains("What was X in 2024?"),
        "the question is revealed"
    );

    // A different notary key, a tampered byte, or untrusted roots: refused.
    let other = format!("03{}", "ab".repeat(32));
    let (v, code) = verify(&w, &p.out, &other, &[]);
    assert_eq!((code, &v["check"]), (4, &Value::from("notary")));
    let mut tampered = presentation.clone();
    let i = tampered.len() - 40;
    tampered[i] ^= 1;
    let bad = w.dir.join("tampered.presentation");
    std::fs::write(&bad, &tampered).unwrap();
    let (v, code) = verify(&w, &bad, &w.notary_key, &[]);
    assert_eq!((code, &v["check"]), (4, &Value::from("presentation")));
    let output = Command::new(BIN)
        .args(["verify", "--offline"])
        .arg(&p.out)
        .args(["--roots", "mozilla", "--notary-key", &w.notary_key])
        .output()
        .unwrap();
    let v: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        v["check"], "presentation",
        "the test CA is not a Mozilla root"
    );
}

#[test]
#[ignore = "real MPC-TLS sessions; needs node and openssl"]
fn tls13_only_seller_is_unprovable_and_never_receives_the_request() {
    let w = world("tls13");
    let s = seller(&w, true);
    let p = prove(&w, &s, "/answer", "tls13", &["--attempts", "3"]);
    assert_eq!(p.exit, 3);
    assert_eq!(p.json["ok"], false);
    // Contacted (TCP, a ClientHello), but no application data: the signed request never left,
    // so the buyer may send it (the same header, the same nonce) without the prover.
    assert_eq!(p.json["phase"], "handshake");
    // Attempts that stalled in MPC setup (before the seller) may be retried; the one that
    // reached the seller is the last. The seller's count below is the invariant.
    assert!(p.json["attempts"].as_u64().unwrap() >= 1);
    assert!(
        p.json["error"]
            .as_str()
            .unwrap()
            .contains("ProtocolVersion"),
        "{}",
        p.json["error"]
    );
    assert_eq!(counts(&s), (0, 0), "the seller saw no request");
    assert!(!p.out.exists() && !p.response.exists());
}

#[test]
#[ignore = "real MPC-TLS sessions; needs node and openssl"]
fn a_session_that_fails_after_sending_is_not_retried() {
    let w = world("big");
    let s = seller(&w, false);
    // The response is bigger than max_recv: the session fails after the paid request went out.
    let p = prove(&w, &s, "/big", "big", &["--attempts", "3"]);
    assert_eq!(p.exit, 3);
    assert_eq!(p.json["phase"], "sent");
    // A setup stall before the seller may add an attempt; the seller's count is the invariant.
    assert!(p.json["attempts"].as_u64().unwrap() >= 1);
    assert!(p.json["error"].as_str().unwrap().contains("max_recv"));
    assert_eq!(
        counts(&s),
        (1, 1),
        "the seller saw the paid request exactly once"
    );
    assert!(!p.out.exists());
}

#[test]
#[ignore = "real MPC-TLS sessions; needs node and openssl"]
fn a_setup_failure_is_retried_without_contacting_the_seller() {
    let mut w = world("setup");
    let s = seller(&w, false);
    // No notary listening: every attempt fails in setup, so all three are made.
    w.notary = format!("127.0.0.1:{}", free_port());
    let p = prove(&w, &s, "/answer", "setup", &["--attempts", "3"]);
    assert_eq!(p.exit, 3);
    assert_eq!(p.json["phase"], "setup");
    assert_eq!(p.json["attempts"], 3);
    assert_eq!(counts(&s), (0, 0));
}

#[test]
fn bad_arguments_still_print_a_result() {
    // The buyer treats a prove without a JSON result as possibly sent, so even a refusal before
    // any socket opens must print one, in phase setup.
    let output = Command::new(BIN)
        .args([
            "prove",
            "--url",
            "http://plain.example/",
            "--ca",
            "/nonexistent.pem",
            "--out",
            "/dev/null",
        ])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(3));
    let v: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        (&v["ok"], &v["phase"]),
        (&Value::Bool(false), &Value::from("setup"))
    );
}
