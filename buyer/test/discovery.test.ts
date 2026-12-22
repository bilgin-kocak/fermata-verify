import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_USER_AGENT,
  DISCOVERY_QUERIES,
  arcOptions,
  defaultSearches,
  discover,
  fetchSearch,
  fetchWithBackoff,
} from "../src/discovery.ts";
import { NETWORKS } from "../src/networks.ts";
import { ARC_USDC, gatewayOption, jsonResponse, listing, vanillaOption } from "./fixtures.ts";

const noSleep = async () => {};

/** A fake Discovery API over a fixed list of items, honouring limit and offset. */
function fakeApi(items: ReturnType<typeof listing>[], pageSize = 2) {
  const calls: URL[] = [];
  const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    expect(new Headers(init?.headers).get("user-agent")).toBe(DEFAULT_USER_AGENT);
    const offset = Number(url.searchParams.get("offset"));
    const page = items.slice(offset, offset + pageSize);
    return jsonResponse({ x402Version: 2, items: page, pagination: { limit: pageSize, offset, total: items.length } });
  });
  return { fetchFn, calls };
}

describe("defaultSearches", () => {
  it("is the FINANCIAL_ANALYSIS category plus the 13 queries from BUILD_PROMPT.md", () => {
    const searches = defaultSearches();
    expect(searches[0]).toEqual({ kind: "category", value: "FINANCIAL_ANALYSIS" });
    expect(searches.slice(1).map((s) => s.value)).toEqual([...DISCOVERY_QUERIES]);
    expect(DISCOVERY_QUERIES).toHaveLength(13);
  });
});

describe("fetchSearch", () => {
  it("pages by offset until it reaches total", async () => {
    const items = [1, 2, 3, 4, 5].map((n) => listing(`https://a.example/${n}`, "x"));
    const { fetchFn, calls } = fakeApi(items);
    const result = await fetchSearch("eip155:5042", { kind: "query", value: "cpi" }, { fetch: fetchFn, sleep: noSleep });
    expect(result.items.map((i) => i.resource)).toEqual(items.map((i) => i.resource));
    expect(result.pages).toBe(3);
    expect(calls.map((u) => u.searchParams.get("offset"))).toEqual(["0", "2", "4"]);
    expect(calls[0]?.searchParams.get("network")).toBe("eip155:5042");
    expect(calls[0]?.searchParams.get("query")).toBe("cpi");
    expect(calls[0]?.searchParams.get("limit")).toBe("200");
    expect(calls[0]?.searchParams.get("siwx")).toBe("false");
  });

  it("sends category searches as category=", async () => {
    const { fetchFn, calls } = fakeApi([]);
    await fetchSearch("eip155:5042", { kind: "category", value: "FINANCIAL_ANALYSIS" }, { fetch: fetchFn });
    expect(calls[0]?.searchParams.get("category")).toBe("FINANCIAL_ANALYSIS");
    expect(calls[0]?.searchParams.has("query")).toBe(false);
  });

  it("stops on an empty page even if total says there is more", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ items: [], pagination: { limit: 200, offset: 0, total: 50 } }));
    const result = await fetchSearch("eip155:5042", { kind: "query", value: "x" }, { fetch: fetchFn });
    expect(result.items).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("fails loudly on an error status or an unexpected shape", async () => {
    const forbidden = vi.fn(async () => new Response("blocked", { status: 403 }));
    await expect(fetchSearch("eip155:5042", { kind: "query", value: "x" }, { fetch: forbidden })).rejects.toThrow("HTTP 403");
    const odd = vi.fn(async () => jsonResponse({ data: [] }));
    await expect(fetchSearch("eip155:5042", { kind: "query", value: "x" }, { fetch: odd })).rejects.toThrow("unexpected page shape");
  });

  it("refuses to loop forever", async () => {
    const endless = vi.fn(async () =>
      jsonResponse({ items: [listing("https://a.example/1", "x")], pagination: { limit: 1, offset: 0, total: 1_000_000 } }),
    );
    await expect(fetchSearch("eip155:5042", { kind: "query", value: "x" }, { fetch: endless, maxPages: 3 })).rejects.toThrow("more than 3 pages");
  });
});

describe("fetchWithBackoff", () => {
  it("retries 429 and 5xx, honouring Retry-After", async () => {
    const sleeps: number[] = [];
    const responses = [
      new Response("", { status: 429, headers: { "retry-after": "2" } }),
      new Response("", { status: 503 }),
      new Response("ok", { status: 200 }),
    ];
    const fetchFn = vi.fn(async () => responses.shift()!);
    const response = await fetchWithBackoff("https://a.example", {}, { fetch: fetchFn, sleep: async (ms) => void sleeps.push(ms) });
    expect(response.status).toBe(200);
    expect(sleeps).toEqual([2000, 2000]);
  });

  it("does not retry other errors, and gives up after the last attempt", async () => {
    const notFound = vi.fn(async () => new Response("", { status: 404 }));
    expect((await fetchWithBackoff("https://a.example", {}, { fetch: notFound, sleep: noSleep })).status).toBe(404);
    expect(notFound).toHaveBeenCalledTimes(1);
    const down = vi.fn(async () => new Response("", { status: 500 }));
    expect((await fetchWithBackoff("https://a.example", {}, { fetch: down, sleep: noSleep }, 3)).status).toBe(500);
    expect(down).toHaveBeenCalledTimes(3);
  });
});

describe("discover", () => {
  it("merges searches by method and resource and records which searches matched", async () => {
    const a = listing("https://a.example/cpi", "CPI");
    const b = listing("https://a.example/rates", "Rates");
    const bPost = listing("https://a.example/rates", "Rates, POST", undefined, { method: "POST" });
    const bySearch: Record<string, unknown[]> = { cpi: [a, a], macro: [a, b, bPost] };
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const items = bySearch[new URL(String(input)).searchParams.get("query") ?? ""] ?? [];
      return jsonResponse({ items, pagination: { limit: 200, offset: 0, total: items.length } });
    });
    const result = await discover(
      "eip155:5042",
      [{ kind: "query", value: "cpi" }, { kind: "query", value: "macro" }],
      { fetch: fetchFn, sleep: noSleep },
    );
    expect(result.listings.map((l) => [l.item.metadata?.method, l.item.resource, l.matchedBy])).toEqual([
      ["GET", "https://a.example/cpi", ["query=cpi", "query=macro"]],
      ["GET", "https://a.example/rates", ["query=macro"]],
      ["POST", "https://a.example/rates", ["query=macro"]],
    ]);
    expect(result.searches[0]).toMatchObject({ search: "query=cpi", fetched: 2, repeats: 1 });
  });
});

describe("arcOptions", () => {
  const arc = NETWORKS.arc;

  it("keeps only USDC on this Arc network, tagging the rail", () => {
    const options = arcOptions(
      [
        gatewayOption("25000"),
        vanillaOption("50000"),
        vanillaOption("10000", { network: "eip155:8453" }),
        vanillaOption("10000", { asset: "0x2222222222222222222222222222222222222222" }),
      ],
      arc,
    );
    expect(options.map((o) => [o.rail, o.amountAtomic])).toEqual([
      ["gateway", 25_000n],
      ["vanilla", 50_000n],
    ]);
  });

  it("does not take testnet options for mainnet or the reverse", () => {
    expect(arcOptions([gatewayOption("1")], NETWORKS.arcTestnet)).toEqual([]);
  });

  it("marks a Gateway option with the wrong contract or no contract as other, never vanilla", () => {
    const wrong = gatewayOption("1", {
      extra: { name: "GatewayWalletBatched", version: "1", verifyingContract: "0x0077777d7EBA4688BDeF3E311b846F25870A19B9" },
    });
    const missing = gatewayOption("1", { extra: { name: "GatewayWalletBatched", version: "1" } });
    const [a, b] = arcOptions([wrong, missing], arc);
    expect(a).toMatchObject({ rail: "other", note: expect.stringContaining("not this network's GatewayWallet") });
    expect(b).toMatchObject({ rail: "other", note: "Gateway option the SDK cannot sign" });
  });

  it("reads the x402 v1 amount field and skips malformed amounts", () => {
    const v1 = { scheme: "exact", network: "eip155:5042", asset: ARC_USDC, maxAmountRequired: "7000", extra: { name: "USDC" } };
    const bad = vanillaOption("0.01");
    expect(arcOptions([v1, bad], arc).map((o) => o.amountAtomic)).toEqual([7000n]);
  });
});
