import { describe, expect, it } from "vitest";

import { NETWORKS } from "../src/networks.ts";
import type { ProbeResult } from "../src/probe.ts";
import { SNAPSHOT_VERSION, parseSnapshot, serializeSnapshot } from "../src/snapshot.ts";
import { listing } from "./fixtures.ts";

describe("snapshot", () => {
  it("round-trips listings and probe results, bigint amounts included", () => {
    const probe: ProbeResult = {
      url: "https://a.example/x",
      method: "GET",
      status: 402,
      source: "header",
      x402Version: 2,
      arc: [{ rail: "gateway", scheme: "exact", amountAtomic: 25_000n, payTo: "0x1", extraName: "GatewayWalletBatched", note: "" }],
      error: null,
      latencyMs: 12,
    };
    const snapshot = {
      version: SNAPSHOT_VERSION,
      generatedAt: "2026-12-22T00:00:00.000Z",
      network: NETWORKS.arc.caip2,
      listings: [{ item: listing("https://a.example/x", "x"), matchedBy: ["query=cpi"] }],
      searches: [{ search: "query=cpi", total: 1, fetched: 1, pages: 1, repeats: 0 }],
      probes: { "GET https://a.example/x": probe },
    };
    const back = parseSnapshot(serializeSnapshot(snapshot));
    expect(back).toEqual(snapshot);
    expect(back.probes["GET https://a.example/x"]?.arc[0]?.amountAtomic).toBe(25_000n);
  });

  it("refuses files that are not a snapshot of this version", () => {
    expect(() => parseSnapshot(JSON.stringify({ generatedAt: "x", listings: [] }))).toThrow("Not a version 1");
  });
});
