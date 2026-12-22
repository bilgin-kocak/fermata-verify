import { generatePrivateKey } from "viem/accounts";
import { describe, expect, it } from "vitest";

import { loadBuyerKey } from "../src/keys.ts";
import { NETWORKS } from "../src/networks.ts";

describe("loadBuyerKey", () => {
  it("never falls back to the local testnet key on mainnet", () => {
    expect(() => loadBuyerKey(NETWORKS.arc, {})).toThrow(/mainnet never uses the local testnet key/);
    expect(() => loadBuyerKey(NETWORKS.arc, { BUYER_PRIVATE_KEY: "  " })).toThrow(/not set/);
  });

  it("takes BUYER_PRIVATE_KEY when it is a 32-byte hex key, and nothing else", () => {
    const key = generatePrivateKey();
    expect(loadBuyerKey(NETWORKS.arc, { BUYER_PRIVATE_KEY: `${key}\n` })).toBe(key);
    expect(loadBuyerKey(NETWORKS.arcTestnet, { BUYER_PRIVATE_KEY: key })).toBe(key);
    expect(() => loadBuyerKey(NETWORKS.arc, { BUYER_PRIVATE_KEY: key.slice(0, 40) })).toThrow(/32-byte hex/);
  });
});
