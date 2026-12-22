/**
 * One paid call against the mock sellers: caps before signing, one send, honest records.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Budget } from "../src/budget.ts";
import { mockServices } from "../src/mock-adapters.ts";
import { chooseRequirement, fetchSend, paidHeaders, payOnce, quote, type SendPaid } from "../src/payer.ts";
import { type Harness, PROTOCOL, QUESTIONS, signerFor, startHarness, usd } from "./harness.ts";

const noSleep = async () => {};

function services(harness: Harness) {
  const [answer, data, fails, wrong] = mockServices(PROTOCOL, harness.sellerUrl, ["answer", "data", "fails-after-payment", "wrong-period"]);
  if (!answer || !data || !fails || !wrong) throw new Error("mock services missing");
  return { answer, data, fails, wrong };
}

const question = QUESTIONS[0]!;

describe("payOnce against the mock sellers", () => {
  let harness: Harness;
  beforeEach(async () => {
    harness = await startHarness({ data: "0.2" });
  });
  afterEach(async () => harness.close());

  it("pays a Gateway seller once, with a signature the facilitator accepts", async () => {
    const budget = new Budget(usd("0.10"), usd("1"));
    const { answer } = services(harness);
    const outcome = await payOnce(answer.adapter.prepare(question), harness.network, "gateway", signerFor(harness, budget), budget, { fetch: harness.fetch, sleep: noSleep });
    expect(outcome.stage).toBe("sent");
    expect(outcome.error).toBeNull();
    expect(outcome.httpStatus).toBe(200);
    expect(outcome.scheme).toBe("gateway");
    expect(outcome.quotedAtomic).toBe(1000n);
    expect(outcome.paidAtomic).toBe(1000n);
    expect(outcome.batchingVersion).toBe("2");
    expect(outcome.payer).toBe(harness.account.address);
    expect(outcome.transaction).toBe(harness.gateway.transfers[0]?.id);
    expect(harness.gateway.verifyCalls).toBe(1);
    expect(harness.gateway.settleCalls).toBe(1);
    expect(harness.sent.filter((r) => r.paid)).toHaveLength(1);
    expect(JSON.parse(outcome.body!.toString()).answer).toMatch(/ANSWER: 1234.5$/);
    expect(budget.committed).toBe(1000n);
  });

  it("sends the same header set a proved call would: lowercase, with fetch's defaults", async () => {
    const { answer } = services(harness);
    const budget = new Budget(usd("0.10"), usd("1"));
    const seen: Readonly<Record<string, string>>[] = [];
    const sendPaid: SendPaid = async (request, headers, timeoutMs) => {
      seen.push(headers);
      return fetchSend(harness.fetch)(request, headers, timeoutMs);
    };
    const outcome = await payOnce(answer.adapter.prepare(question), harness.network, "gateway", signerFor(harness, budget), budget, { fetch: harness.fetch, sleep: noSleep, sendPaid });
    expect(outcome.stage).toBe("sent");
    // The adapter's own headers first (it sets accept), then the payment, then fetch's defaults.
    expect(Object.keys(seen[0]!)).toEqual(["content-type", "accept", "payment-signature", "accept-language", "sec-fetch-mode", "user-agent", "accept-encoding"]);
    expect(seen[0]!["accept-encoding"]).toBe("identity");
    expect(paidHeaders({ "User-Agent": "adapter/1", Accept: "application/json" }, "sig")).toEqual({
      "user-agent": "adapter/1",
      accept: "application/json",
      "payment-signature": "sig",
      "accept-language": "*",
      "sec-fetch-mode": "cors",
      "accept-encoding": "identity",
    });
  });

  it("refuses a price above the per-call cap without ever signing", async () => {
    const budget = new Budget(usd("0.10"), usd("1"));
    const signer = signerFor(harness, budget);
    const sign = vi.spyOn(signer, "sign");
    const { data } = services(harness);
    const outcome = await payOnce(data.adapter.prepare(question), harness.network, "gateway", signer, budget, { fetch: harness.fetch, sleep: noSleep });
    expect(outcome.stage).toBe("refused");
    expect(outcome.error).toMatch(/above the per-call cap/);
    expect(outcome.quotedAtomic).toBe(200000n);
    expect(outcome.paidAtomic).toBe(0n);
    expect(sign).not.toHaveBeenCalled();
    expect(harness.sent.filter((r) => r.paid)).toHaveLength(0);
    expect(harness.gateway.verifyCalls).toBe(0);
    expect(budget.committed).toBe(0n);
  });

  it("refuses a call that would pass the run cap", async () => {
    const budget = new Budget(usd("0.10"), usd("0.0025"));
    const { answer } = services(harness);
    const signer = signerFor(harness, budget);
    const stages = [];
    for (let i = 0; i < 3; i++) {
      stages.push((await payOnce(answer.adapter.prepare(question), harness.network, "gateway", signer, budget, { fetch: harness.fetch, sleep: noSleep })).stage);
    }
    expect(stages).toEqual(["sent", "sent", "refused"]);
    expect(harness.gateway.settleCalls).toBe(2);
    expect(budget.committed).toBe(2000n);
  });

  it("the signer itself refuses an amount other than the one reserved", async () => {
    const budget = new Budget(usd("0.10"), usd("1"));
    const signer = signerFor(harness, budget);
    const quoted = await quote(services(harness).answer.adapter.prepare(question), harness.network, "gateway", { fetch: harness.fetch, sleep: noSleep });
    if (!quoted.ok) throw new Error(quoted.error);
    const paymentRequired = { ...quoted.quote.paymentRequired, accepts: [quoted.quote.requirement] };
    await expect(signer.sign(paymentRequired, 999n)).rejects.toThrow(/not the reserved/);
    const tooBig = { ...paymentRequired, accepts: [{ ...quoted.quote.requirement, amount: "200000" }] };
    await expect(signer.sign(tooBig, 200000n)).rejects.toThrow();
  });

  it("records a seller that takes the payment and then fails, and does not retry", async () => {
    const budget = new Budget(usd("0.10"), usd("1"));
    const { fails } = services(harness);
    const outcome = await payOnce(fails.adapter.prepare(question), harness.network, "gateway", signerFor(harness, budget), budget, { fetch: harness.fetch, sleep: noSleep });
    expect(outcome.stage).toBe("sent");
    expect(outcome.httpStatus).toBe(500);
    expect(outcome.paidAtomic).toBe(1000n);
    expect(outcome.error).toMatch(/HTTP 500 after payment; not retried/);
    expect(outcome.transaction).toBe(harness.gateway.transfers[0]?.id);
    expect(harness.sent.filter((r) => r.paid)).toHaveLength(1);
    expect(harness.gateway.settleCalls).toBe(1);
  });

  it("never resends after the signed request was sent, even when the connection drops", async () => {
    const budget = new Budget(usd("0.10"), usd("1"));
    harness.dropPaidResponses = true;
    const { answer } = services(harness);
    const outcome = await payOnce(answer.adapter.prepare(question), harness.network, "gateway", signerFor(harness, budget), budget, { fetch: harness.fetch, sleep: noSleep });
    expect(outcome.stage).toBe("sent");
    expect(outcome.httpStatus).toBeNull();
    expect(outcome.paidAtomic).toBe(1000n);
    expect(outcome.error).toMatch(/after signing; not retried/);
    expect(outcome.nonce).toMatch(/^0x[0-9a-f]{64}$/);
    expect(harness.sent.filter((r) => r.paid)).toHaveLength(1);
    expect(harness.gateway.settleCalls).toBe(1);
  });

  it("counts nothing when the facilitator reports the settlement failed", async () => {
    harness.gateway.settleMode = "fail";
    const budget = new Budget(usd("0.10"), usd("1"));
    const { answer } = services(harness);
    const outcome = await payOnce(answer.adapter.prepare(question), harness.network, "gateway", signerFor(harness, budget), budget, { fetch: harness.fetch, sleep: noSleep });
    expect(outcome.stage).toBe("sent");
    expect(outcome.httpStatus).toBe(402);
    expect(outcome.paidAtomic).toBe(0n);
    expect(outcome.error).toMatch(/payment not taken: HTTP 402 \(insufficient_balance\)/);
    expect(harness.sent.filter((r) => r.paid)).toHaveLength(1);
  });

  it("retries failures before payment, then gives up without signing", async () => {
    const budget = new Budget(usd("0.10"), usd("1"));
    const { answer } = services(harness);
    let failures = 2;
    const flaky: typeof fetch = async (input, init) => {
      if (failures-- > 0) throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
      return harness.fetch(input, init);
    };
    const ok = await payOnce(answer.adapter.prepare(question), harness.network, "gateway", signerFor(harness, budget), budget, { fetch: flaky, sleep: noSleep });
    expect(ok.stage).toBe("sent");
    expect(ok.preAttempts).toBe(3);

    const down: typeof fetch = async () => new Response("busy", { status: 503 });
    const failed = await payOnce(answer.adapter.prepare(question), harness.network, "gateway", signerFor(harness, budget), budget, { fetch: down, sleep: noSleep });
    expect(failed.stage).toBe("unpaid_failed");
    expect(failed.preAttempts).toBe(4);
    expect(failed.scheme).toBeNull();
    expect(failed.error).toMatch(/unpaid request got 503/);
    expect(budget.committed).toBe(1000n);
  });

  it("chooses the Arc USDC option for the rail, highest batching version first", async () => {
    const quoted = await quote(services(harness).answer.adapter.prepare(question), harness.network, "gateway", { fetch: harness.fetch, sleep: noSleep });
    if (!quoted.ok) throw new Error(quoted.error);
    const accepts = quoted.quote.paymentRequired.accepts;
    expect(accepts.map((r) => r.extra?.version)).toEqual(["1", "2"]);
    expect(chooseRequirement(accepts, harness.network, "gateway")?.extra?.version).toBe("2");
    expect(chooseRequirement(accepts, harness.network, "vanilla")).toBeNull();
    const other = { ...harness.network, caip2: "eip155:5042" as const };
    expect(chooseRequirement(accepts, other, "gateway")).toBeNull();
  });
});
