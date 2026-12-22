/**
 * Whole runs against the four mock sellers: plan, order, concurrency, ledger, resume, the
 * in-flight journal, settlement polling, reconciliation and the dry run.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { mockServices } from "../src/mock-adapters.ts";
import { MOCK_SELLERS, neighbourValue } from "../src/mock-sellers.ts";
import { planCalls, runOrder } from "../src/plan.ts";
import { dryRun, nextRunManifest, reconcile } from "../src/reconcile.ts";
import { type CallRecord, readJsonl } from "../src/records.ts";
import { runCalls, runPaths, type RunOptions } from "../src/runner.ts";
import { sampled } from "../src/seed.ts";
import { pollSettlements, readBalances, type SettlementDeps } from "../src/settlement.ts";
import { type Harness, KEYS, PROTOCOL, QUESTIONS, signerFor, startHarness, usd } from "./harness.ts";
import { Budget } from "../src/budget.ts";

const SEED = Buffer.alloc(32, 7);
const noSleep = async () => {};

describe("the fake Gateway is strict", () => {
  let harness: Harness;
  beforeEach(async () => {
    harness = await startHarness();
  });
  afterEach(async () => harness.close());

  it("rejects a tampered signature, so the other tests prove real signing", async () => {
    const { quote } = await import("../src/payer.ts");
    const { encodePaymentSignatureHeader } = await import("@x402/core/http");
    const [answer] = mockServices(PROTOCOL, harness.sellerUrl, ["answer"]);
    const request = answer!.adapter.prepare(QUESTIONS[0]!);
    const quoted = await quote(request, harness.network, "gateway", { fetch, sleep: noSleep });
    if (!quoted.ok) throw new Error(quoted.error);
    const budget = new Budget(usd("0.10"), usd("1"));
    budget.reserve(quoted.quote.priceAtomic);
    const payload = await signerFor(harness, budget).sign({ ...quoted.quote.paymentRequired, accepts: [quoted.quote.requirement] }, quoted.quote.priceAtomic);
    const signature = (payload.payload as { signature: string }).signature;
    const flipped = `${signature.slice(0, 10)}${signature[10] === "a" ? "b" : "a"}${signature.slice(11)}`;
    const tampered = { ...payload, payload: { ...payload.payload, signature: flipped } };
    const response = await fetch(request.url, {
      method: "POST",
      headers: { ...request.headers, "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(tampered) },
      body: request.body!,
    });
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error: "Payment verification failed" });
    expect(harness.gateway.settleCalls).toBe(0);
  });
});

describe("runCalls", () => {
  let harness: Harness;
  let dir: string;
  let options: RunOptions;
  let settlementDeps: SettlementDeps;

  beforeEach(async () => {
    harness = await startHarness();
    dir = mkdtempSync(join(tmpdir(), "fermata-run-"));
    const budget = new Budget(usd("0.10"), usd("1"));
    options = {
      runId: "test-run",
      network: harness.network,
      services: mockServices(PROTOCOL, harness.sellerUrl, MOCK_SELLERS),
      questions: QUESTIONS,
      repetitions: 2,
      seed: SEED,
      k: 4,
      maxPriceAtomic: budget.maxPriceAtomic,
      maxTotalAtomic: budget.maxTotalAtomic,
      maxConcurrent: 2,
      makeSigner: (runBudget) => signerFor(harness, runBudget),
      payer: { fetch: harness.fetch, sleep: noSleep },
      paths: runPaths(dir, "test-run"),
    };
    const rpc: typeof fetch = async (input, init) => {
      if (String(input) !== "http://rpc.invalid/") return harness.fetch(input, init);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x00000000000000000000000000000000000000000000000000000000004c4b40" }));
    };
    settlementDeps = { fetch: rpc, network: harness.network, rpcUrl: "http://rpc.invalid/", sleep: noSleep };
  });
  afterEach(async () => {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("makes every planned call once and writes one ledger line each", async () => {
    const summary = await runCalls(options);
    const records = readJsonl<CallRecord>(options.paths.ledger);
    expect(summary.planned).toBe(4 * 6 * 2);
    expect(records).toHaveLength(48);
    expect(new Set(records.map((r) => `${r.service_id}|${r.question_id}|${r.rep}`)).size).toBe(48);
    expect(summary.byStage).toEqual({ sent: 48 });
    expect(harness.sent.filter((r) => r.paid)).toHaveLength(48);
    expect(harness.gateway.settleCalls).toBe(48);
    expect(summary.signedAtomic).toBe(48n * 1000n);
    // Field set of BUILD_PROMPT §4, plus n, payment and proof.
    expect(Object.keys(records[0]!).sort()).toEqual(
      [
        "run_id", "service_id", "endpoint", "question_id", "rep", "n", "scheme", "quoted_usd", "paid_usd", "http_status",
        "latency_s", "transaction", "transfer_id", "settlement_status", "settlement_tx", "response_sha256", "sampled",
        "presentation_sha256", "prove_status", "verdict", "parsed", "answer_line", "diagnostic", "error", "started_at",
        "finished_at", "payment", "proof",
      ].sort(),
    );
  });

  it("runs repetition 1 before repetition 2, at most 2 at a time per service", async () => {
    await runCalls(options);
    const records = readJsonl<CallRecord>(options.paths.ledger);
    const lastRep1 = Math.max(...records.filter((r) => r.rep === 1).map((r) => Date.parse(r.finished_at)));
    const firstRep2 = Math.min(...records.filter((r) => r.rep === 2).map((r) => Date.parse(r.started_at)));
    expect(firstRep2).toBeGreaterThanOrEqual(lastRep1);
    for (const path of ["/answer", "/data", "/fails-after-payment", "/wrong-period"]) {
      expect(harness.maxInFlight.get(path)).toBeLessThanOrEqual(2);
    }
    expect(Math.max(...harness.maxInFlight.values())).toBe(2);
  });

  it("numbers the plan by service, question and rep, and samples by the seed", async () => {
    await runCalls(options);
    const records = readJsonl<CallRecord>(options.paths.ledger);
    const plan = planCalls(options.services, QUESTIONS, 2, SEED, 4);
    for (const record of records) {
      const planned = plan.find((c) => c.serviceId === record.service_id && c.question.id === record.question_id && c.rep === record.rep);
      expect(record.n).toBe(planned?.n);
      expect(record.sampled).toBe(sampled(SEED, record.n, 4));
      expect(record.prove_status).toBe(record.sampled ? "not_attempted" : null);
      // No prover configured: the reason says so (test/prove.e2e.test.ts runs one).
      expect(record.proof?.reason ?? null).toBe(record.sampled ? "no prover configured for this run" : null);
    }
    expect(records.some((r) => r.sampled)).toBe(true);
    const order = runOrder(plan, SEED);
    expect(order.map((rep) => rep.length)).toEqual([24, 24]);
  });

  it("keeps bodies and replies private and records what each mock did", async () => {
    await runCalls(options);
    const records = readJsonl<CallRecord>(options.paths.ledger);
    const replies = readJsonl<{ service_id: string; question_id: string; reply: string | null }>(join(options.paths.privateDir, "replies.jsonl"));
    for (const record of records) {
      expect(record.response_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(existsSync(join(options.paths.privateDir, "bodies", `${record.response_sha256}.bin`))).toBe(true);
    }
    const ledgerText = readFileSync(options.paths.ledger, "utf8");
    expect(ledgerText).not.toMatch(/ANSWER:/);
    const reply = (service: string, question: string) => replies.find((r) => r.service_id === service && r.question_id === question)?.reply;
    expect(reply("mock-answer", "mock-tenk_revenue-01")).toMatch(/ANSWER: 1234.5$/);
    expect(reply("mock-data", "mock-treasury_10y-01")).toBe("ANSWER: 4.31");
    expect(reply("mock-data", "mock-tenk_filing-02")).toBe("ANSWER: 0000000001-24-000007");
    const key = KEYS.find((k) => k.id === "mock-treasury_10y-01")!;
    expect(reply("mock-wrong-period", "mock-treasury_10y-01")).toBe(`ANSWER: ${neighbourValue(key, key.as_of)}`);
    expect(reply("mock-wrong-period", "mock-tenk_filing-01")).toBe("ANSWER: 2022-02-16");
    const failed = records.filter((r) => r.service_id === "mock-fails-after-payment");
    expect(failed).toHaveLength(12);
    for (const r of failed) {
      expect(r.http_status).toBe(500);
      expect(r.paid_usd).toBe("0.001000");
      expect(r.error).toMatch(/after payment; not retried/);
    }
  });

  it("resumes without calling anything twice", async () => {
    await runCalls(options);
    const before = harness.sent.length;
    const again = await runCalls(options);
    expect(again.made).toBe(0);
    expect(again.alreadyDone).toBe(48);
    expect(harness.sent.length).toBe(before);
  });

  it("stops starting calls when asked, and the rest run on resume", async () => {
    const stop = new AbortController();
    let seen = 0;
    const first = await runCalls({ ...options, log: () => (++seen >= 5 ? stop.abort() : undefined), stop: stop.signal });
    expect(first.made).toBeGreaterThanOrEqual(5);
    expect(first.made).toBeLessThan(48);
    const second = await runCalls(options);
    expect(first.made + second.made).toBe(48);
    expect(harness.gateway.settleCalls).toBe(48);
  });

  it("records a call that was signed and sent but never written, and never pays it again", async () => {
    await runCalls(options);
    const lines = readFileSync(options.paths.ledger, "utf8").trimEnd().split("\n");
    const lost = JSON.parse(lines.at(-1)!) as CallRecord;
    writeFileSync(options.paths.ledger, `${lines.slice(0, -1).join("\n")}\n`);
    const settled = harness.gateway.settleCalls;
    const resumed = await runCalls(options);
    expect(resumed.interrupted).toBe(1);
    expect(resumed.made).toBe(0);
    expect(harness.gateway.settleCalls).toBe(settled);
    const records = readJsonl<CallRecord>(options.paths.ledger);
    const filled = records.at(-1)!;
    expect([filled.service_id, filled.question_id, filled.rep]).toEqual([lost.service_id, lost.question_id, lost.rep]);
    expect(filled.paid_usd).toBe("0.001000");
    expect(filled.error).toMatch(/interrupted after the payment was signed and sent/);
    expect(filled.payment?.nonce).toBe(lost.payment?.nonce);
    // A sampled call lost this way cannot be proved; an unsampled one has no proof status.
    expect(filled.prove_status).toBe(filled.sampled ? "unprovable" : null);
  });

  it("refuses to resume a ledger written for a different plan", async () => {
    await runCalls(options);
    await expect(runCalls({ ...options, questions: QUESTIONS.slice(1) })).rejects.toThrow(/plan changed/);
  });

  it("counts what a resumed run already signed against the run cap", async () => {
    await runCalls({ ...options, maxTotalAtomic: usd("0.010") });
    let records = readJsonl<CallRecord>(options.paths.ledger);
    expect(records.filter((r) => r.payment?.stage === "sent")).toHaveLength(10);
    expect(records.filter((r) => r.error?.startsWith("refused by cap"))).toHaveLength(38);
    await runCalls({ ...options, maxTotalAtomic: usd("0.012"), retryUnpaid: true });
    records = readJsonl<CallRecord>(options.paths.ledger);
    const latest = new Map(records.map((r) => [`${r.service_id}|${r.question_id}|${r.rep}`, r]));
    expect([...latest.values()].filter((r) => r.payment?.stage === "sent")).toHaveLength(12);
    expect(harness.gateway.settleCalls).toBe(12);
  });

  it("follows every payment to completed or failed, and reconciles with the balance", async () => {
    const start = await readBalances(harness.account.address, settlementDeps);
    await runCalls(options);
    harness.gateway.pollsPerStep = 2;
    const failed = harness.gateway.transfers[3]!;
    harness.gateway.failNonces.add(failed.nonce);
    const settlements = join(dir, "runs", "test-run", "settlements.jsonl");
    const first = await pollSettlements(options.paths.ledger, settlements, settlementDeps, { rounds: 2, intervalMs: 0 });
    expect(first.pending).toBe(48);
    const done = await pollSettlements(options.paths.ledger, settlements, settlementDeps, { rounds: 20, intervalMs: 0 });
    expect(done).toEqual({ final: 48, pending: 0 });
    const updates = readJsonl<{ settlement_status: string; transfer_id: string; settlement_tx: string | null }>(settlements);
    const final = new Map(updates.map((u) => [u.transfer_id, u]));
    expect([...final.values()].filter((u) => u.settlement_status === "completed")).toHaveLength(47);
    expect(final.get(failed.id)?.settlement_status).toBe("failed");
    expect([...final.values()].every((u) => u.settlement_status === "failed" || /^0x[0-9a-f]{64}$/.test(u.settlement_tx ?? ""))).toBe(true);

    const end = await readBalances(harness.account.address, settlementDeps);
    const report = reconcile("test-run", options.paths.ledger, settlements, start, end);
    expect(report.gateway.ledger_paid_usd).toBe("0.048000");
    expect(report.gateway.failed_usd).toBe("0.001000");
    expect(report.gateway.balance_change_usd).toBe("0.048000");
    // The fake debits at settlement and never refunds, so a failed transfer shows as a difference.
    expect(report.gateway.difference_usd).toBe("0.001000");
    expect(report.by_settlement).toEqual({ completed: 47, failed: 1 });
  });

  it("finds a Gateway transfer by payer and nonce when the seller sent no transaction", async () => {
    harness.dropPaidResponses = true;
    await runCalls({ ...options, services: options.services.slice(0, 1), questions: QUESTIONS.slice(0, 1), repetitions: 1 });
    const [record] = readJsonl<CallRecord>(options.paths.ledger);
    expect(record?.transaction).toBeNull();
    const settlements = join(dir, "settlements.jsonl");
    await pollSettlements(options.paths.ledger, settlements, settlementDeps, { rounds: 10, intervalMs: 0 });
    const [last] = readJsonl<{ transfer_id: string; settlement_status: string }>(settlements).slice(-1);
    expect(last?.transfer_id).toBe(harness.gateway.transfers[0]?.id);
    expect(last?.settlement_status).toBe("completed");
  });

  it("runs a dry run from the command line without a key", async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const run = promisify(execFile);
    const env = { ...process.env, FERMATA_CHAIN: "arcTestnet", BUYER_PRIVATE_KEY: "", MAX_TOTAL_USD: "1" };
    const { stdout } = await run(process.execPath, [new URL("../src/run.ts", import.meta.url).pathname, "--mocks", harness.sellerUrl, "--dry-run"], { env });
    expect(stdout).toMatch(/nothing signed, nothing paid/);
    expect(stdout).toMatch(/mock-answer {2}gateway {2}12 calls × \$0\.001000 a call = \$0\.012000/);
    expect(stdout).toMatch(/Total: 48 calls, estimated \$0\.048000/);
    expect(harness.gateway.verifyCalls).toBe(0);
  });

  it("refuses a mock run on mainnet, the shortlist on testnet, and a benchmark run without proofs", async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const run = promisify(execFile);
    const script = new URL("../src/run.ts", import.meta.url).pathname;
    const mainnet = { ...process.env, FERMATA_CHAIN: "arc", FERMATA_ALLOW_MAINNET: "yes", BUYER_PRIVATE_KEY: "" };
    const testnet = { ...process.env, FERMATA_CHAIN: "arcTestnet" };
    await expect(run(process.execPath, [script, "--mocks", harness.sellerUrl, "--dry-run"], { env: mainnet })).rejects.toMatchObject({ stderr: expect.stringMatching(/testnet only/) });
    await expect(run(process.execPath, [script, "--run-id", "x"], { env: testnet })).rejects.toMatchObject({
      stderr: expect.stringMatching(/services\.yaml is for eip155:5042, but FERMATA_CHAIN selects eip155:5042002/),
    });
    await expect(run(process.execPath, [script, "--run-id", "x"], { env: mainnet })).rejects.toMatchObject({ stderr: expect.stringMatching(/pass --prove/) });
    await expect(run(process.execPath, [script, "--run-id", "x", "--prove"], { env: { ...process.env, FERMATA_CHAIN: "arc", FERMATA_ALLOW_MAINNET: "" } })).rejects.toMatchObject({
      stderr: expect.stringMatching(/Refusing Arc mainnet/),
    });
    await expect(run(process.execPath, [script, "--services", "c-nope", "--dry-run"], { env: testnet })).rejects.toMatchObject({ stderr: expect.stringMatching(/not in services\.yaml: c-nope/) });
  }, 30_000); // five node processes, each loading the SDK

  it("quotes every service in a dry run without signing", async () => {
    const signer = signerFor(harness, new Budget(usd("0.10"), usd("1")));
    const report = await dryRun({
      services: options.services,
      questions: QUESTIONS,
      repetitions: 2,
      network: harness.network,
      maxPriceAtomic: usd("0.10"),
      maxTotalAtomic: usd("0.02"),
      deps: { fetch: harness.fetch, sleep: noSleep },
    });
    void signer;
    expect(report.services.map((s) => [s.service_id, s.calls, s.quoted_usd, s.estimate_usd])).toEqual([
      ["mock-answer", 12, "0.001000", "0.012000"],
      ["mock-data", 12, "0.001000", "0.012000"],
      ["mock-fails-after-payment", 12, "0.001000", "0.012000"],
      ["mock-wrong-period", 12, "0.001000", "0.012000"],
    ]);
    expect(report.total_usd).toBe("0.048000");
    expect(report.over_run_cap).toBe(true);
    expect(harness.sent.filter((r) => r.paid)).toHaveLength(0);
    expect(harness.gateway.verifyCalls).toBe(0);
  });
});

describe("nextRunManifest", () => {
  it("finds the next run by the same buyer on the same network", () => {
    const dir = mkdtempSync(join(tmpdir(), "fermata-runs-"));
    try {
      const write = (id: string, buyer: string, network: string, created_at: string) => {
        mkdirSync(join(dir, id), { recursive: true });
        writeFileSync(join(dir, id, "manifest.json"), JSON.stringify({ run_id: id, buyer, network, created_at }));
      };
      write("a", "0xB", "eip155:5042002", "2026-12-22T11:00:00.000Z");
      write("b", "0xB", "eip155:5042002", "2026-12-22T11:30:00.000Z");
      write("c", "0xB", "eip155:5042002", "2026-12-22T11:10:00.000Z");
      write("other-buyer", "0xC", "eip155:5042002", "2026-12-22T11:05:00.000Z");
      write("other-network", "0xB", "eip155:5042", "2026-12-22T11:05:00.000Z");
      const run = { run_id: "a", buyer: "0xB", network: "eip155:5042002", created_at: "2026-12-22T11:00:00.000Z" };
      expect(nextRunManifest(dir, run)?.run_id).toBe("c");
      expect(nextRunManifest(dir, { ...run, run_id: "b", created_at: "2026-12-22T11:30:00.000Z" })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
