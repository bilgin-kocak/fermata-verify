import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";
import { NETWORKS } from "../src/networks.js";

/** Parse the committed .env.example the way a dotenv loader would (KEY=VALUE, # comments). */
function envExample(): Record<string, string> {
  const text = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match?.[1] !== undefined) env[match[1]] = match[2] ?? "";
  }
  return env;
}

describe("loadConfig", () => {
  it("defaults to Arc testnet with the protocol's caps", () => {
    const config = loadConfig({});
    expect(config.network).toBe(NETWORKS.arcTestnet);
    expect(config.rpcUrl).toBe("https://rpc.testnet.arc.io");
    expect(config.maxPriceAtomic).toBe(100_000n); // $0.10
    expect(config.maxTotalAtomic).toBe(60_000_000n); // $60
  });

  it("accepts the committed .env.example as is, and gets the same defaults", () => {
    const env = envExample();
    expect(env.BUYER_PRIVATE_KEY).toBe("");
    expect(loadConfig(env)).toEqual(loadConfig({}));
  });

  it("refuses mainnet unless FERMATA_ALLOW_MAINNET is exactly yes", () => {
    expect(() => loadConfig({ FERMATA_CHAIN: "arc" })).toThrow(/Refusing Arc mainnet/);
    expect(() => loadConfig({ FERMATA_CHAIN: "arc", FERMATA_ALLOW_MAINNET: "true" })).toThrow(
      /Refusing Arc mainnet/,
    );
    const config = loadConfig({ FERMATA_CHAIN: "arc", FERMATA_ALLOW_MAINNET: "yes" });
    expect(config.network.chainId).toBe(5042);
  });

  it("rejects an unknown chain", () => {
    expect(() => loadConfig({ FERMATA_CHAIN: "base" })).toThrow(/FERMATA_CHAIN/);
  });

  it("rejects zero, malformed or inconsistent caps", () => {
    expect(() => loadConfig({ MAX_PRICE_USD: "0" })).toThrow(/greater than zero/);
    expect(() => loadConfig({ MAX_TOTAL_USD: "lots" })).toThrow(/MAX_TOTAL_USD/);
    expect(() => loadConfig({ MAX_PRICE_USD: "5", MAX_TOTAL_USD: "1" })).toThrow(/above MAX_TOTAL_USD/);
  });

  it("uses ARC_RPC_URL when it is set", () => {
    expect(loadConfig({ ARC_RPC_URL: "http://127.0.0.1:8545" }).rpcUrl).toBe("http://127.0.0.1:8545");
  });
});

describe("NETWORKS", () => {
  it("keeps CAIP-2 ids consistent with chain ids", () => {
    for (const network of Object.values(NETWORKS)) {
      expect(network.caip2).toBe(`eip155:${network.chainId}`);
    }
  });
});
