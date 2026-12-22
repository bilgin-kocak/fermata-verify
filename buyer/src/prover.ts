/**
 * The proving transport: a sampled call's signed request goes through `fermata-attest prove`
 * (TLSNotary, `attest/`), and the presentation is verified offline before the call counts as
 * proved.
 *
 * Never pay twice. The signed payment header is fixed before the prover starts, so every attempt
 * carries the same authorization and nonce. Beyond that, each `prove` result says how far it got
 * (`attest/src/prove.rs`, `Phase`):
 *
 * - `setup`: MPC setup with the notary failed; the seller was never contacted. Retried (a fresh
 *   process, the same header) up to `attempts`.
 * - `handshake`: the seller was contacted, but no TLS application data was written: the request
 *   never left. Not retried through the prover. The call goes out once with plain `fetch`
 *   instead, with the same header, and is recorded `unprovable` with the reason. (Were the
 *   request somehow delivered after all, the second send would carry an already-used nonce,
 *   which the facilitator refuses to settle again.)
 * - `sent`, or no readable result at all: the request may have reached the seller. Nothing is
 *   sent again. The response, if the prover read one, is the call's response; the call is
 *   `unprovable`.
 *
 * Presentations, the responses the prover read and nothing else are written under the run's
 * private directory (`presentations/`). Only their SHA-256 goes in the ledger.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { HttpRequest, PaidSend, SendPaid } from "./payer.ts";
import { sha256Hex } from "./payer.ts";
import type { ProofDetail, ProvePhase } from "./records.ts";

export interface ProverConfig {
  /** The `fermata-attest` binary. */
  readonly bin: string;
  /** The notary's TCP address, host:port. */
  readonly notary: string;
  /** The published notary key (compressed SEC1, hex): a presentation signed by any other is unprovable. */
  readonly notaryKey: string;
  /** PEM files of CAs to trust for sellers (test CAs for the mocks). */
  readonly ca: readonly string[];
  /** Trust Mozilla's root program (real sellers). */
  readonly mozillaRoots: boolean;
  /** `host:port=ip:port` pins for the prover's seller socket. */
  readonly resolve: readonly string[];
  /** Prover processes in all; only a `setup` failure is retried. */
  readonly attempts: number;
  readonly maxSent: number;
  readonly maxRecv: number;
  readonly setupTimeoutSecs: number;
  readonly attemptTimeoutSecs: number;
}

/**
 * A response past `maxRecv` fails the session after the paid request went out, so the call is
 * paid and lost: the limit is set far above any response the shortlist documents (128 KiB). A
 * larger limit costs nothing on a small response; proving time follows the bytes received (about
 * 1.5 s for 1.5 kB and 9 s for 40 kB, locally). An attempt is bounded at 200 s, above the paid
 * fetch's 180 s (payer.ts), and the notary's sessions at 240 s (`notary --timeout-secs`).
 */
export const DEFAULT_PROVER = {
  attempts: 3,
  maxSent: 6144,
  maxRecv: 131072,
  setupTimeoutSecs: 10,
  attemptTimeoutSecs: 200,
} as const;

export interface ExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** Set when the process never started (missing binary): nothing can have been sent. */
  readonly spawnError: string | null;
}

export type Exec = (bin: string, args: readonly string[], stdin: string, timeoutMs: number) => Promise<ExecResult>;

/** Runs a child process with `stdin`, killing it after `timeoutMs`. */
export const spawnExec: Exec = (bin, args, stdin, timeoutMs) =>
  new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, RUST_LOG: "error" } });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let started = false;
    child.once("spawn", () => {
      started = true;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr, timedOut, spawnError: started ? null : error.message });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, spawnError: null });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });

/** What `fermata-attest prove` prints (camelCase, as in `attest/src/main.rs`). */
interface ProveJson {
  readonly ok: boolean;
  readonly phase: ProvePhase;
  readonly attempts?: number;
  readonly error?: string;
  readonly status?: number;
  readonly presentationSha256?: string;
  readonly presentationBytes?: number;
  readonly notaryKey?: string;
  readonly proveMs?: number;
  readonly notaryBytes?: { readonly sent: number; readonly received: number };
  readonly lenSent?: number;
  readonly lenReceived?: number;
}

interface CapturedResponse {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly bodyBase64: string;
  readonly bodyError: string | null;
  readonly latencyMs: number;
}

interface VerifyJson {
  readonly ok: boolean;
  readonly check?: string;
  readonly error?: string;
  readonly presentationSha256?: string;
  readonly notaryKey?: string;
  readonly origin?: string;
  readonly target?: string;
  readonly method?: string;
  readonly status?: number | null;
  readonly responseSha256?: string | null;
  readonly hiddenHeaders?: readonly string[];
}

function parseJson<T>(text: string): T | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value !== null && typeof value === "object" ? (value as T) : null;
  } catch {
    return null;
  }
}

function readCaptured(path: string): CapturedResponse | null {
  if (!existsSync(path)) return null;
  return parseJson<CapturedResponse>(readFileSync(path, "utf8"));
}

function responseOf(captured: CapturedResponse): PaidSend {
  const headers = new Map<string, string>();
  for (const [name, value] of captured.headers) {
    const key = name.toLowerCase();
    headers.set(key, headers.has(key) ? `${headers.get(key)}, ${value}` : value);
  }
  return {
    kind: "response",
    status: captured.status,
    header: (name) => headers.get(name.toLowerCase()) ?? null,
    body: Buffer.from(captured.bodyBase64, "base64"),
    bodyError: captured.bodyError,
    latencyS: captured.latencyMs / 1000,
  };
}

function trustArgs(config: ProverConfig): string[] {
  const args: string[] = [];
  for (const ca of config.ca) args.push("--ca", ca);
  if (config.mozillaRoots) args.push("--roots", "mozilla");
  return args;
}

/** Offline verification of a presentation, checked against what the buyer sent and read. */
export async function verifyOffline(
  config: ProverConfig,
  exec: Exec,
  presentationPath: string,
  expected: { readonly url: string; readonly method: string; readonly status: number; readonly responseSha256: string },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const args = ["verify", "--offline", presentationPath, ...trustArgs(config), "--notary-key", config.notaryKey];
  const result = await exec(config.bin, args, "", 60_000);
  const v = parseJson<VerifyJson>(result.stdout);
  if (!v) return { ok: false, reason: `verify gave no result (exit ${result.code}): ${result.stderr.trim().split("\n").pop() ?? ""}` };
  if (!v.ok) return { ok: false, reason: `${v.check ?? "?"} check failed: ${v.error ?? "?"}` };
  const url = new URL(expected.url);
  const fileSha = sha256Hex(readFileSync(presentationPath));
  const mismatches: string[] = [];
  if (v.presentationSha256 !== fileSha) mismatches.push("presentation hash");
  if (v.origin !== url.origin) mismatches.push(`origin ${v.origin} (sent to ${url.origin})`);
  if (v.target !== `${url.pathname}${url.search}`) mismatches.push(`target ${v.target}`);
  if (v.method !== expected.method) mismatches.push(`method ${v.method}`);
  if (v.status !== expected.status) mismatches.push(`status ${v.status} (read ${expected.status})`);
  if (v.responseSha256 !== expected.responseSha256) mismatches.push("response body differs from the one read");
  if (!v.hiddenHeaders?.includes("payment-signature")) mismatches.push("payment header not hidden");
  return mismatches.length === 0 ? { ok: true } : { ok: false, reason: `presentation does not match the call: ${mismatches.join("; ")}` };
}

export interface ProvingSend {
  readonly send: SendPaid;
  /** What happened, once `send` has returned. */
  readonly detail: () => ProofDetail;
}

/**
 * A transport for call `n` that proves it. `fallback` sends the same signed request without the
 * prover, used only when the prover never sent it.
 */
export function createProvingSend(
  config: ProverConfig,
  files: { readonly dir: string; readonly n: number },
  deps: { readonly exec: Exec; readonly fallback: SendPaid },
): ProvingSend {
  let detail: ProofDetail = {
    status: "not_attempted",
    reason: "the paid request was not sent",
    phase: null,
    attempts: 0,
    sent_without_prover: false,
    prove_ms: null,
    presentation_file: null,
    presentation_sha256: null,
    presentation_bytes: null,
    notary_key: null,
    mpc_bytes: null,
    len_sent: null,
    len_received: null,
  };
  const base = `${files.n}`;
  const presentationPath = join(files.dir, `${base}.presentation`);
  const responsePath = join(files.dir, `${base}.response.json`);
  const bodyPath = join(files.dir, `${base}.request-body`);

  const send: SendPaid = async (request: HttpRequest, headers, timeoutMs) => {
    const unprovableWithoutSending = async (reason: string, phase: ProvePhase | null, attempts: number, proveMs: number | null): Promise<PaidSend> => {
      detail = { ...detail, status: "unprovable", reason, phase, attempts, prove_ms: proveMs, sent_without_prover: true };
      return deps.fallback(request, headers, timeoutMs);
    };
    if (!request.url.startsWith("https://")) {
      return unprovableWithoutSending("not an https URL: TLSNotary proves TLS sessions only", null, 0, null);
    }
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
    if (lines.some((line) => /[\r\n]/.test(line))) {
      return unprovableWithoutSending("a header contains a line break", null, 0, null);
    }
    mkdirSync(files.dir, { recursive: true });
    if (request.body !== undefined) writeFileSync(bodyPath, request.body, { mode: 0o600 });
    const args = [
      "prove",
      "--notary", config.notary,
      ...trustArgs(config),
      ...config.resolve.flatMap((pin) => ["--resolve", pin]),
      "--url", request.url,
      "--method", request.method,
      "--headers-from", "-",
      "--body", request.body === undefined ? "" : `@${bodyPath}`,
      "--out", presentationPath,
      "--response-out", responsePath,
      "--attempts", "1",
      "--setup-timeout-secs", String(config.setupTimeoutSecs),
      "--attempt-timeout-secs", String(config.attemptTimeoutSecs),
      "--max-sent", String(config.maxSent),
      "--max-recv", String(config.maxRecv),
    ];
    const killAfterMs = (config.setupTimeoutSecs + config.attemptTimeoutSecs + 15) * 1000;
    const started = performance.now();
    let attempts = 0;
    let phase: ProvePhase = "unknown";
    let reason = "no attempt made";
    let proved: ProveJson | null = null;
    try {
      for (let attempt = 1; attempt <= Math.max(1, config.attempts); attempt++) {
        rmSync(responsePath, { force: true });
        rmSync(presentationPath, { force: true });
        const result = await deps.exec(config.bin, args, `${lines.join("\n")}\n`, killAfterMs);
        if (result.spawnError !== null) {
          phase = "setup";
          reason = `the prover did not start: ${result.spawnError}`;
          break;
        }
        attempts++;
        const out = parseJson<ProveJson>(result.stdout);
        if (!out) {
          // No result: it may have died after sending. Assume it did.
          phase = "unknown";
          reason = `the prover gave no result (exit ${result.code}${result.timedOut ? ", killed after its time limit" : ""})`;
          break;
        }
        phase = out.phase;
        if (out.ok) {
          proved = out;
          break;
        }
        reason = out.error ?? `the prover failed (exit ${result.code})`;
        if (phase !== "setup") break;
      }
    } finally {
      rmSync(bodyPath, { force: true });
    }
    const proveMs = Math.round(performance.now() - started);

    if (!proved && (phase === "setup" || phase === "handshake")) {
      // The request never left the prover: send it once, the same header, without it.
      return unprovableWithoutSending(reason, phase, attempts, proveMs);
    }
    const captured = readCaptured(responsePath);
    detail = { ...detail, status: "unprovable", reason, phase, attempts, prove_ms: proveMs };
    if (!proved) {
      if (captured) return responseOf(captured);
      return { kind: "failed", error: `sent through the prover, which failed: ${reason}`, latencyS: null };
    }

    detail = {
      ...detail,
      notary_key: proved.notaryKey ?? null,
      mpc_bytes: proved.notaryBytes ? proved.notaryBytes.sent + proved.notaryBytes.received : null,
      len_sent: proved.lenSent ?? null,
      len_received: proved.lenReceived ?? null,
    };
    if (!captured) {
      detail = { ...detail, reason: "the prover wrote a presentation but no response" };
      return { kind: "failed", error: "sent through the prover, which wrote no response", latencyS: null };
    }
    const response = responseOf(captured);
    const bytes = readFileSync(presentationPath);
    detail = {
      ...detail,
      presentation_file: `presentations/${base}.presentation`,
      presentation_sha256: sha256Hex(bytes),
      presentation_bytes: bytes.length,
    };
    const verified = await verifyOffline(config, deps.exec, presentationPath, {
      url: request.url,
      method: request.method,
      status: captured.status,
      responseSha256: sha256Hex(response.kind === "response" && response.body ? response.body : Buffer.alloc(0)),
    });
    detail = verified.ok
      ? { ...detail, status: "proved", reason: null }
      : { ...detail, status: "unprovable", reason: `presentation failed offline verification: ${verified.reason}` };
    return response;
  };

  return { send, detail: () => detail };
}

/** The checks before a proving run starts: the binary runs and the notary accepts connections. */
export async function checkProver(config: ProverConfig, exec: Exec, connect: (hostPort: string) => Promise<void>): Promise<string> {
  const version = await exec(config.bin, ["--version"], "", 10_000);
  if (version.spawnError !== null || version.code !== 0) {
    throw new Error(`${config.bin} does not run (${version.spawnError ?? `exit ${version.code}`}); build it with: cd attest && cargo build --release`);
  }
  if (!/^(02|03)[0-9a-f]{64}$/.test(config.notaryKey)) throw new Error(`the notary key is not a compressed secp256k1 key: ${config.notaryKey}`);
  await connect(config.notary).catch((error: unknown) => {
    throw new Error(`no notary at ${config.notary} (${(error as Error).message}); start one with fermata-attest notary`);
  });
  return version.stdout.trim();
}
