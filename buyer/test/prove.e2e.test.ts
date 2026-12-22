/**
 * End to end with real TLSNotary: the runner pays the mock sellers over HTTPS (behind Circle's
 * real seller middleware and a local Gateway stand-in), and sends the sampled calls through
 * `fermata-attest prove` and a notary process. Skipped when the attestor is not built
 * (`cd attest && cargo build --release`) or openssl is missing.
 *
 * Checks: every sampled call to a TLS 1.2 seller is proved and verifies offline; a sampled call to
 * the TLS 1.3-only seller is unprovable and still answered, with one send; every payment reaches
 * a seller exactly once.
 */

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Budget } from "../src/budget.ts";
import { mockServices } from "../src/mock-adapters.ts";
import { createMockSellerApp, listen } from "../src/mock-sellers.ts";
import { NETWORKS } from "../src/networks.ts";
import { planCalls } from "../src/plan.ts";
import { createPaymentSigner, sha256Hex } from "../src/payer.ts";
import { DEFAULT_PROVER, type ProverConfig } from "../src/prover.ts";
import { type CallRecord, readJsonl } from "../src/records.ts";
import { runCalls, runPaths } from "../src/runner.ts";
import { type FakeGateway, startFakeGateway } from "./fake-gateway.ts";
import { KEYS, PROTOCOL, QUESTIONS, usd } from "./harness.ts";

const REPO = resolve(import.meta.dirname, "../..");
const BIN = process.env.FERMATA_ATTEST_BIN ?? join(REPO, "attest/target/release/fermata-attest");
const haveOpenssl = (() => {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const ready = existsSync(BIN) && haveOpenssl;
// CI's attestor job sets this, so a missing binary fails there instead of skipping.
if (process.env.FERMATA_REQUIRE_E2E === "1" && !ready) throw new Error(`end-to-end proof test required, but ${BIN} or openssl is missing`);

function waitPort(port: number): Promise<void> {
  return new Promise((ok, fail) => {
    let tries = 0;
    const attempt = () => {
      const socket = connect({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.end();
        ok();
      });
      socket.once("error", () => {
        if (++tries > 100) fail(new Error(`nothing on ${port}`));
        else setTimeout(attempt, 50);
      });
    };
    attempt();
  });
}

describe.skipIf(!ready)("sampled calls through TLSNotary", () => {
  let dir: string;
  let gateway: FakeGateway;
  let servers: Server[] = [];
  let notary: ChildProcess;
  let config: ProverConfig;
  let records: CallRecord[];
  let privateDir: string;
  const runId = "e2e";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "fermata-e2e-"));
    execFileSync(join(REPO, "attest/scripts/gen-test-ca.sh"), [join(dir, "tls"), "localhost"], { stdio: "ignore" });
    // This worker's fetch trusts the test CA, as `run --mocks-ca` does.
    setDefaultCACertificates([...getCACertificates("default"), readFileSync(join(dir, "tls/ca.pem"), "utf8")]);
    const key = JSON.parse(execFileSync(BIN, ["keygen", "--out", join(dir, "notary.key")], { encoding: "utf8" })) as { notaryKey: string };
    const notaryPort = 20000 + Math.floor(Math.random() * 20000);
    notary = spawn(BIN, ["notary", "--listen", `127.0.0.1:${notaryPort}`, "--key-file", join(dir, "notary.key"), "--ca", join(dir, "tls/ca.pem")], {
      stdio: "ignore",
      env: { ...process.env, RUST_LOG: "error" },
    });
    await waitPort(notaryPort);

    gateway = await startFakeGateway();
    const seller = privateKeyToAccount(generatePrivateKey());
    const app = createMockSellerApp({ sellerAddress: seller.address, network: NETWORKS.arcTestnet.caip2, facilitatorUrl: gateway.url, questions: QUESTIONS, keys: KEYS });
    const tls12 = await listen(app, 0, "127.0.0.1", { dir: join(dir, "tls") });
    const tls13 = await listen(app, 0, "127.0.0.1", { dir: join(dir, "tls"), minVersion: "TLSv1.3" });
    servers = [tls12.server, tls13.server];
    const pins = [tls12.url, tls13.url].map((u) => `localhost:${new URL(u).port}=127.0.0.1:${new URL(u).port}`);
    config = { ...DEFAULT_PROVER, bin: BIN, notary: `127.0.0.1:${notaryPort}`, notaryKey: key.notaryKey, ca: [join(dir, "tls/ca.pem")], mozillaRoots: false, resolve: pins };

    const services = mockServices(PROTOCOL, tls12.url, ["answer", "data", "fails-after-payment"], tls13.url);
    const network = { ...NETWORKS.arcTestnet, gatewayApi: gateway.url };
    const buyer = privateKeyToAccount(generatePrivateKey());
    const budget = new Budget(usd("0.10"), usd("1"));
    const paths = runPaths(dir, runId);
    privateDir = paths.privateDir;
    const questions = QUESTIONS.slice(0, 3);
    // The first seed whose plan samples every service and leaves some calls unsampled.
    let seed = Buffer.alloc(32);
    for (let b = 0; b < 256; b++) {
      seed = Buffer.alloc(32, b);
      const plan = planCalls(services, questions, 1, seed, 2);
      if (services.every((svc) => plan.some((c) => c.serviceId === svc.id && c.sampled)) && plan.some((c) => !c.sampled)) break;
    }
    await runCalls({
      runId,
      network,
      services,
      questions,
      repetitions: 1,
      seed,
      k: 2,
      maxPriceAtomic: budget.maxPriceAtomic,
      maxTotalAtomic: budget.maxTotalAtomic,
      maxConcurrent: 2,
      makeSigner: (b) => createPaymentSigner(buyer, network, b),
      payer: { fetch, sleep: async () => {} },
      paths,
      prover: { config },
    });
    records = readJsonl<CallRecord>(paths.ledger);
  }, 240_000);

  afterAll(async () => {
    notary?.kill();
    for (const server of servers) await new Promise<void>((r) => server.close(() => r()));
    await gateway?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("pays every call once, sampled or not", () => {
    expect(records).toHaveLength(4 * 3);
    expect(records.every((r) => r.payment?.stage === "sent")).toBe(true);
    // The middleware verifies and settles each paid request it receives: one per call means no
    // payment reached a seller twice, through the prover or around it.
    expect(gateway.settleCalls).toBe(records.length);
    expect(new Set(records.map((r) => r.payment?.nonce)).size).toBe(records.length);
  });

  it("samples every service at least once with this seed", () => {
    for (const id of ["mock-answer", "mock-data", "mock-fails-after-payment", "mock-answer-tls13"]) {
      expect(records.some((r) => r.service_id === id && r.sampled), id).toBe(true);
    }
    expect(records.some((r) => !r.sampled)).toBe(true);
  });

  it("proves each sampled call to a TLS 1.2 seller, and the presentation verifies offline", () => {
    const proved = records.filter((r) => r.sampled && r.service_id !== "mock-answer-tls13");
    for (const r of proved) {
      expect(r.prove_status, `${r.service_id} ${r.question_id}: ${r.proof?.reason}`).toBe("proved");
      expect(r.proof?.notary_key).toBe(config.notaryKey);
      const path = join(privateDir, r.proof!.presentation_file!);
      expect(sha256Hex(readFileSync(path))).toBe(r.presentation_sha256);
      const out = JSON.parse(
        execFileSync(BIN, ["verify", "--offline", path, "--ca", config.ca[0]!, "--notary-key", config.notaryKey], { encoding: "utf8" }),
      ) as { ok: boolean; responseSha256: string; status: number; hiddenHeaders: string[] };
      expect(out.ok).toBe(true);
      expect(out.status).toBe(r.http_status);
      expect(out.responseSha256).toBe(r.response_sha256);
      expect(out.hiddenHeaders).toEqual(["payment-signature"]);
      // Proved calls still carry the seller's settlement report.
      expect(r.transaction).toMatch(/^[0-9a-f-]{36}$/);
    }
    // The seller that takes the payment then fails: proved, with its 500.
    expect(proved.find((r) => r.service_id === "mock-fails-after-payment")?.http_status).toBe(500);
  });

  it("marks a sampled call to the TLS 1.3-only seller unprovable, and still answers it once", () => {
    const tls13 = records.filter((r) => r.sampled && r.service_id === "mock-answer-tls13");
    for (const r of tls13) {
      expect(r.prove_status).toBe("unprovable");
      expect(r.presentation_sha256).toBeNull();
      // Attempts that stalled in MPC setup, before the seller, may be retried; never one past it.
      expect(r.proof).toMatchObject({ phase: "handshake", sent_without_prover: true });
      expect(r.proof!.attempts).toBeGreaterThanOrEqual(1);
      expect(r.proof?.reason).toContain("ProtocolVersion");
      expect(r.http_status).toBe(200);
      expect(r.response_sha256).not.toBeNull();
    }
  });

  it("leaves unsampled calls unproved", () => {
    for (const r of records.filter((x) => !x.sampled)) {
      expect(r.prove_status).toBeNull();
      expect(r.proof).toBeNull();
    }
  });
});
