/**
 * The proving transport against a scripted `fermata-attest`: which outcome retries, which falls
 * back to one plain send, which sends nothing more, and what each records.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { HttpRequest, PaidSend, SendPaid } from "../src/payer.ts";
import { sha256Hex } from "../src/payer.ts";
import { createProvingSend, DEFAULT_PROVER, type Exec, type ExecResult, type ProverConfig } from "../src/prover.ts";

const NOTARY_KEY = `02${"11".repeat(32)}`;
const REQUEST: HttpRequest = { url: "https://seller.test:8443/answer?x=1", method: "POST", headers: { "content-type": "application/json" }, body: '{"prompt":"q"}' };
const HEADERS = { "content-type": "application/json", "PAYMENT-SIGNATURE": "eyJzaWduZWQiOnRydWV9" };
const BODY = Buffer.from('{"answer":"42"}');

type ProveStep =
  | { readonly kind: "ok" }
  | { readonly kind: "fail"; readonly phase: "setup" | "handshake" | "sent"; readonly response?: boolean }
  | { readonly kind: "garbage" }
  | { readonly kind: "spawn-error" };

interface Script {
  readonly prove: ProveStep[];
  readonly verify?: (args: readonly string[]) => Record<string, unknown>;
}

function arg(args: readonly string[], name: string): string {
  const i = args.indexOf(name);
  if (i < 0) throw new Error(`no ${name}`);
  return args[i + 1]!;
}

function fakeAttest(script: Script) {
  const calls: { args: readonly string[]; stdin: string; body: string | null }[] = [];
  const result = (stdout: unknown, code: number): ExecResult => ({ code, stdout: JSON.stringify(stdout), stderr: "", timedOut: false, spawnError: null });
  const exec: Exec = async (_bin, args, stdin) => {
    if (args[0] === "verify") {
      const presentation = readFileSync(args[2]!);
      const ok = {
        ok: true,
        presentationSha256: sha256Hex(presentation),
        notaryKey: NOTARY_KEY,
        origin: "https://seller.test:8443",
        target: "/answer?x=1",
        method: "POST",
        status: 200,
        responseSha256: sha256Hex(BODY),
        hiddenHeaders: ["payment-signature"],
      };
      const v = script.verify ? { ...ok, ...script.verify(args) } : ok;
      return result(v, v.ok ? 0 : 4);
    }
    const bodyArg = arg(args, "--body");
    calls.push({ args, stdin, body: bodyArg.startsWith("@") ? readFileSync(bodyArg.slice(1), "utf8") : null });
    const step = script.prove.shift();
    if (!step) throw new Error("the prover was run more often than scripted");
    if (step.kind === "spawn-error") return { code: null, stdout: "", stderr: "", timedOut: false, spawnError: "spawn fermata-attest ENOENT" };
    if (step.kind === "garbage") return { code: null, stdout: "", stderr: "killed", timedOut: true, spawnError: null };
    const writeResponse = () =>
      writeFileSync(arg(args, "--response-out"), JSON.stringify({ status: 200, headers: [["content-type", "application/json"], ["payment-response", "eyJ0eCI6MX0="]], bodyBase64: BODY.toString("base64"), bodyError: null, latencyMs: 250 }));
    if (step.kind === "ok") {
      writeResponse();
      writeFileSync(arg(args, "--out"), Buffer.from("presentation bytes"));
      return result({ ok: true, phase: "sent", attempts: 1, status: 200, notaryKey: NOTARY_KEY, notaryBytes: { sent: 100, received: 20 }, lenSent: 300, lenReceived: 200, proveMs: 900 }, 0);
    }
    if (step.response) writeResponse();
    return result({ ok: false, phase: step.phase, attempts: 1, error: `failed in ${step.phase}` }, 3);
  };
  return { exec, calls };
}

function counting(): { send: SendPaid; sent: Readonly<Record<string, string>>[] } {
  const sent: Readonly<Record<string, string>>[] = [];
  return {
    sent,
    send: async (_request, headers): Promise<PaidSend> => {
      sent.push(headers);
      return { kind: "response", status: 200, header: () => null, body: Buffer.from("plain"), bodyError: null, latencyS: 0.1 };
    },
  };
}

describe("createProvingSend", () => {
  let dir: string;
  let config: ProverConfig;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fermata-prove-"));
    config = { ...DEFAULT_PROVER, bin: "fermata-attest", notary: "127.0.0.1:7047", notaryKey: NOTARY_KEY, ca: ["/ca.pem"], mozillaRoots: false, resolve: ["seller.test:8443=127.0.0.1:8443"] };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("proves, verifies offline and returns the response the prover read", async () => {
    const attest = fakeAttest({ prove: [{ kind: "ok" }] });
    const plain = counting();
    const proving = createProvingSend(config, { dir, n: 7 }, { exec: attest.exec, fallback: plain.send });
    const out = await proving.send(REQUEST, HEADERS, 1000);
    expect(out.kind).toBe("response");
    if (out.kind !== "response") return;
    expect(out.body).toEqual(BODY);
    expect(out.header("Payment-Response")).toBe("eyJ0eCI6MX0=");
    expect(out.latencyS).toBe(0.25);
    expect(plain.sent).toHaveLength(0);
    const d = proving.detail();
    expect(d).toMatchObject({ status: "proved", reason: null, phase: "sent", attempts: 1, sent_without_prover: false, presentation_file: "presentations/7.presentation", presentation_bytes: 18, notary_key: NOTARY_KEY, mpc_bytes: 120 });
    expect(d.presentation_sha256).toBe(sha256Hex(Buffer.from("presentation bytes")));
    // Headers on stdin (never argv), the body from a private file that is removed afterwards.
    const call = attest.calls[0]!;
    expect(call.stdin).toBe("content-type: application/json\nPAYMENT-SIGNATURE: eyJzaWduZWQiOnRydWV9\n");
    expect(call.args.join(" ")).not.toContain("eyJzaWduZWQi");
    expect(call.body).toBe('{"prompt":"q"}');
    expect(arg(call.args, "--attempts")).toBe("1");
    expect(arg(call.args, "--resolve")).toBe("seller.test:8443=127.0.0.1:8443");
  });

  it("retries a setup failure with the same signed header, and only that", async () => {
    const attest = fakeAttest({ prove: [{ kind: "fail", phase: "setup" }, { kind: "fail", phase: "setup" }, { kind: "ok" }] });
    const plain = counting();
    const proving = createProvingSend(config, { dir, n: 1 }, { exec: attest.exec, fallback: plain.send });
    await proving.send(REQUEST, HEADERS, 1000);
    expect(attest.calls).toHaveLength(3);
    expect(new Set(attest.calls.map((c) => c.stdin)).size).toBe(1);
    expect(plain.sent).toHaveLength(0);
    expect(proving.detail()).toMatchObject({ status: "proved", attempts: 3 });
  });

  it("sends once without the prover when setup never succeeds", async () => {
    const attest = fakeAttest({ prove: [{ kind: "fail", phase: "setup" }, { kind: "fail", phase: "setup" }, { kind: "fail", phase: "setup" }] });
    const plain = counting();
    const proving = createProvingSend(config, { dir, n: 1 }, { exec: attest.exec, fallback: plain.send });
    const out = await proving.send(REQUEST, HEADERS, 1000);
    expect(out.kind === "response" && out.body?.toString()).toBe("plain");
    expect(plain.sent).toEqual([HEADERS]);
    expect(proving.detail()).toMatchObject({ status: "unprovable", reason: "failed in setup", phase: "setup", attempts: 3, sent_without_prover: true });
  });

  it("a handshake failure (say TLS 1.3 only) is not retried; the same header goes out once by fetch", async () => {
    const attest = fakeAttest({ prove: [{ kind: "fail", phase: "handshake" }] });
    const plain = counting();
    const proving = createProvingSend(config, { dir, n: 1 }, { exec: attest.exec, fallback: plain.send });
    await proving.send(REQUEST, HEADERS, 1000);
    expect(attest.calls).toHaveLength(1);
    expect(plain.sent).toEqual([HEADERS]);
    expect(proving.detail()).toMatchObject({ status: "unprovable", phase: "handshake", attempts: 1, sent_without_prover: true });
  });

  it("after sending, nothing is sent again; the response the prover read is kept", async () => {
    const attest = fakeAttest({ prove: [{ kind: "fail", phase: "sent", response: true }] });
    const plain = counting();
    const proving = createProvingSend(config, { dir, n: 1 }, { exec: attest.exec, fallback: plain.send });
    const out = await proving.send(REQUEST, HEADERS, 1000);
    expect(out.kind === "response" && out.body).toEqual(BODY);
    expect(attest.calls).toHaveLength(1);
    expect(plain.sent).toHaveLength(0);
    expect(proving.detail()).toMatchObject({ status: "unprovable", reason: "failed in sent", phase: "sent", sent_without_prover: false, presentation_sha256: null });
  });

  it("after sending with no response, the call failed: nothing is sent again", async () => {
    const attest = fakeAttest({ prove: [{ kind: "fail", phase: "sent" }] });
    const plain = counting();
    const proving = createProvingSend(config, { dir, n: 1 }, { exec: attest.exec, fallback: plain.send });
    const out = await proving.send(REQUEST, HEADERS, 1000);
    expect(out).toMatchObject({ kind: "failed", error: "sent through the prover, which failed: failed in sent" });
    expect(plain.sent).toHaveLength(0);
  });

  it("a prover that dies without a result is assumed to have sent", async () => {
    const attest = fakeAttest({ prove: [{ kind: "garbage" }] });
    const plain = counting();
    const proving = createProvingSend(config, { dir, n: 1 }, { exec: attest.exec, fallback: plain.send });
    const out = await proving.send(REQUEST, HEADERS, 1000);
    expect(out.kind).toBe("failed");
    expect(attest.calls).toHaveLength(1);
    expect(plain.sent).toHaveLength(0);
    expect(proving.detail()).toMatchObject({ status: "unprovable", phase: "unknown" });
    expect(proving.detail().reason).toContain("killed after its time limit");
  });

  it("a prover that never started sent nothing: one plain send", async () => {
    const attest = fakeAttest({ prove: [{ kind: "spawn-error" }] });
    const plain = counting();
    const proving = createProvingSend(config, { dir, n: 1 }, { exec: attest.exec, fallback: plain.send });
    await proving.send(REQUEST, HEADERS, 1000);
    expect(plain.sent).toHaveLength(1);
    expect(proving.detail()).toMatchObject({ status: "unprovable", phase: "setup", attempts: 0, sent_without_prover: true });
  });

  it("a presentation that fails offline verification is unprovable, its hash kept", async () => {
    const attest = fakeAttest({ prove: [{ kind: "ok" }], verify: () => ({ ok: false, check: "notary", error: "signed by notary key 03ab, not the published 0211" }) });
    const proving = createProvingSend(config, { dir, n: 2 }, { exec: attest.exec, fallback: counting().send });
    const out = await proving.send(REQUEST, HEADERS, 1000);
    expect(out.kind).toBe("response");
    const d = proving.detail();
    expect(d.status).toBe("unprovable");
    expect(d.reason).toBe("presentation failed offline verification: notary check failed: signed by notary key 03ab, not the published 0211");
    expect(d.presentation_sha256).toBe(sha256Hex(Buffer.from("presentation bytes")));
  });

  it("a presentation of another response, origin or target is unprovable", async () => {
    const attest = fakeAttest({ prove: [{ kind: "ok" }], verify: () => ({ responseSha256: "00", origin: "https://other.test:8443", target: "/x" }) });
    const proving = createProvingSend(config, { dir, n: 3 }, { exec: attest.exec, fallback: counting().send });
    await proving.send(REQUEST, HEADERS, 1000);
    expect(proving.detail().reason).toBe(
      "presentation failed offline verification: presentation does not match the call: origin https://other.test:8443 (sent to https://seller.test:8443); target /x; response body differs from the one read",
    );
  });

  it("a plain-HTTP endpoint cannot be proved: sent once without the prover", async () => {
    const attest = fakeAttest({ prove: [] });
    const plain = counting();
    const proving = createProvingSend(config, { dir, n: 1 }, { exec: attest.exec, fallback: plain.send });
    await proving.send({ ...REQUEST, url: "http://seller.test/answer" }, HEADERS, 1000);
    expect(attest.calls).toHaveLength(0);
    expect(plain.sent).toHaveLength(1);
    expect(proving.detail()).toMatchObject({ status: "unprovable", reason: "not an https URL: TLSNotary proves TLS sessions only" });
  });
});
