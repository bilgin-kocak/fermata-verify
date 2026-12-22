/**
 * Test setup: the four mock sellers behind the SDK's real middleware, a local Gateway stand-in,
 * a fresh buyer key, and a fetch that counts what the buyer sends.
 */

import type { Server } from "node:http";

import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { Budget } from "../src/budget.ts";
import { createMockSellerApp, type FixtureKey, listen, type MockSellerName } from "../src/mock-sellers.ts";
import { type ArcNetwork, NETWORKS } from "../src/networks.ts";
import { createPaymentSigner } from "../src/payer.ts";
import { loadProtocol, type Question, readJsonl } from "../src/records.ts";
import { type FakeGateway, startFakeGateway } from "./fake-gateway.ts";

export const PROTOCOL = loadProtocol();
export const QUESTIONS = readJsonl<Question>(new URL("../fixtures/mock/questions.jsonl", import.meta.url).pathname);
export const KEYS = readJsonl<FixtureKey & { as_of: string }>(new URL("../fixtures/mock/keys.jsonl", import.meta.url).pathname);

export interface SentRequest {
  readonly url: string;
  readonly method: string;
  readonly paid: boolean;
}

export interface Harness {
  readonly gateway: FakeGateway;
  readonly sellerUrl: string;
  readonly network: ArcNetwork;
  readonly account: ReturnType<typeof privateKeyToAccount>;
  readonly sellerAddress: string;
  readonly sent: SentRequest[];
  /** Fetch that records every request and lets a test break the paid ones. */
  readonly fetch: typeof fetch;
  /** Make the next paid request throw after it was sent (the seller still settles it). */
  dropPaidResponses: boolean;
  inFlight: Map<string, number>;
  maxInFlight: Map<string, number>;
  close(): Promise<void>;
}

export async function startHarness(prices: Partial<Record<MockSellerName, string>> = {}): Promise<Harness> {
  const gateway = await startFakeGateway();
  const seller = privateKeyToAccount(generatePrivateKey());
  const app = createMockSellerApp({
    sellerAddress: seller.address,
    network: NETWORKS.arcTestnet.caip2,
    facilitatorUrl: gateway.url,
    questions: QUESTIONS,
    keys: KEYS,
    prices,
  });
  const { server, url } = await listen(app);
  const network: ArcNetwork = { ...NETWORKS.arcTestnet, gatewayApi: gateway.url };
  const harness: Harness = {
    gateway,
    sellerUrl: url,
    network,
    account: privateKeyToAccount(generatePrivateKey()),
    sellerAddress: seller.address,
    sent: [],
    dropPaidResponses: false,
    inFlight: new Map(),
    maxInFlight: new Map(),
    fetch: async (input, init) => {
      const target = String(input);
      const headers = new Headers(init?.headers);
      const paid = headers.has("payment-signature");
      harness.sent.push({ url: target, method: init?.method ?? "GET", paid });
      const path = new URL(target).pathname;
      harness.inFlight.set(path, (harness.inFlight.get(path) ?? 0) + 1);
      harness.maxInFlight.set(path, Math.max(harness.maxInFlight.get(path) ?? 0, harness.inFlight.get(path) ?? 0));
      try {
        const response = await fetch(input, init);
        if (paid && harness.dropPaidResponses) {
          await response.arrayBuffer();
          throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
        }
        return response;
      } finally {
        harness.inFlight.set(path, (harness.inFlight.get(path) ?? 1) - 1);
      }
    },
    close: async () => {
      await new Promise<void>((resolve) => (server as Server).close(() => resolve()));
      await gateway.close();
    },
  };
  return harness;
}

export function signerFor(harness: Harness, budget: Budget) {
  return createPaymentSigner(harness.account, harness.network, budget);
}

export const usd = (text: string) => BigInt(Math.round(Number(text) * 1_000_000));
