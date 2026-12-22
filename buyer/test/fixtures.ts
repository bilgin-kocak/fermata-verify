/** Synthetic Discovery listings shaped like the real Arc mainnet ones seen on 2026-12-22. */

import type { DiscoveryItem, PaymentRequirement } from "../src/discovery.ts";

export const ARC = "eip155:5042";
export const ARC_USDC = "0x3600000000000000000000000000000000000000";
export const GATEWAY_WALLET = "0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE";
export const SELLER = "0x1111111111111111111111111111111111111111";

export function gatewayOption(amount: string, overrides: Partial<PaymentRequirement> = {}): PaymentRequirement {
  return {
    scheme: "exact",
    network: ARC,
    asset: ARC_USDC,
    payTo: SELLER,
    amount,
    maxTimeoutSeconds: 604900,
    // Some sellers write the contract in lower case.
    extra: { name: "GatewayWalletBatched", version: "1", verifyingContract: GATEWAY_WALLET.toLowerCase() },
    ...overrides,
  };
}

export function vanillaOption(amount: string, overrides: Partial<PaymentRequirement> = {}): PaymentRequirement {
  return {
    scheme: "exact",
    network: ARC,
    asset: ARC_USDC,
    payTo: SELLER,
    amount,
    maxTimeoutSeconds: 300,
    extra: { name: "USDC", version: "2", assetTransferMethod: "eip3009" },
    ...overrides,
  };
}

export function listing(
  resource: string,
  description: string,
  accepts: PaymentRequirement[] = [gatewayOption("25000")],
  extra: { method?: string; input?: unknown; provider?: string } = {},
): DiscoveryItem {
  return {
    resource,
    type: "http",
    x402Version: 2,
    lastUpdated: "2026-12-20T00:00:00.000Z",
    accepts,
    metadata: {
      provider: { name: extra.provider ?? "Example", category: "FINANCIAL_ANALYSIS", tags: ["macro"] },
      method: extra.method ?? "GET",
      description,
      input: extra.input ?? {},
      output: {},
      siwx: false,
      supportsVanillax402: accepts.some((a) => a.extra?.name === "USDC"),
      supportsCircleGateway: accepts.some((a) => a.extra?.name === "GatewayWalletBatched"),
    },
  };
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

export function base64Json(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64");
}
