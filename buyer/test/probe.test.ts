import { describe, expect, it, vi } from "vitest";

import { NETWORKS } from "../src/networks.ts";
import { exampleValue, mapLimited, probe402, probeBody, probeUrl, siteKey } from "../src/probe.ts";
import { base64Json, gatewayOption, jsonResponse, listing, vanillaOption } from "./fixtures.ts";

const arc = NETWORKS.arc;
const PAYMENT_HEADERS = ["payment-signature", "x-payment", "authorization"];

function recordingFetch(response: () => Response) {
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    return response();
  });
  return { fetchFn, requests };
}

describe("probe402", () => {
  it("reads x402 v2 requirements from the PAYMENT-REQUIRED header", async () => {
    const header = base64Json({ x402Version: 2, accepts: [gatewayOption("25000"), vanillaOption("30000", { network: "eip155:8453" })] });
    const { fetchFn, requests } = recordingFetch(() => new Response("{}", { status: 402, headers: { "payment-required": header } }));
    const result = await probe402(listing("https://a.example/cpi", "CPI"), arc, { fetch: fetchFn });
    expect(result).toMatchObject({ status: 402, source: "header", x402Version: 2, error: null });
    expect(result.arc.map((o) => [o.rail, o.amountAtomic])).toEqual([["gateway", 25_000n]]);
    expect(requests[0]?.init?.method).toBe("GET");
    expect(requests[0]?.init?.body).toBeUndefined();
  });

  it("reads x402 v1 requirements from the JSON body", async () => {
    const body = { x402Version: 1, accepts: [{ ...vanillaOption("50000"), amount: undefined, maxAmountRequired: "50000" }] };
    const { fetchFn } = recordingFetch(() => jsonResponse(body, { status: 402 }));
    const result = await probe402(listing("https://a.example/x", "x"), arc, { fetch: fetchFn });
    expect(result).toMatchObject({ source: "body", x402Version: 1, error: null });
    expect(result.arc.map((o) => [o.rail, o.amountAtomic])).toEqual([["vanilla", 50_000n]]);
  });

  it("uses the listing's method and sends POST with an empty JSON body", async () => {
    const { fetchFn, requests } = recordingFetch(() => new Response("", { status: 402, headers: { "payment-required": base64Json({ accepts: [] }) } }));
    await probe402(listing("https://a.example/ask", "x", undefined, { method: "post" }), arc, { fetch: fetchFn });
    const init = requests[0]?.init;
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe("{}");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
  });

  it("never sends a payment or credential header", async () => {
    const { fetchFn, requests } = recordingFetch(() => new Response("", { status: 402 }));
    await probe402(listing("https://a.example/x", "x"), arc, { fetch: fetchFn });
    const headers = new Headers(requests[0]?.init?.headers);
    for (const name of PAYMENT_HEADERS) expect(headers.has(name)).toBe(false);
  });

  it("reports a non-402 answer, an unreadable header and a failed request without throwing", async () => {
    const ok = await probe402(listing("https://a.example/x", "x"), arc, { fetch: async () => new Response("free", { status: 200 }) });
    expect(ok).toMatchObject({ status: 200, source: null, arc: [], error: "expected 402, got 200" });

    const garbled = await probe402(listing("https://a.example/x", "x"), arc, {
      fetch: async () => new Response("", { status: 402, headers: { "payment-required": "not base64 json" } }),
    });
    expect(garbled).toMatchObject({ status: 402, source: "header", error: "unreadable PAYMENT-REQUIRED header" });

    const empty = await probe402(listing("https://a.example/x", "x"), arc, { fetch: async () => new Response("<html>", { status: 402 }) });
    expect(empty).toMatchObject({ status: 402, source: null, error: "402 without readable payment requirements" });

    const failed = await probe402(listing("https://a.example/x", "x"), arc, {
      fetch: async () => {
        throw new Error("connect ECONNREFUSED");
      },
    });
    expect(failed).toMatchObject({ status: null, error: "connect ECONNREFUSED" });

    const overflow = await probe402(listing("https://a.example/x", "x"), arc, {
      fetch: async () => {
        throw new TypeError("fetch failed", { cause: Object.assign(new Error("Headers Overflow Error"), { code: "UND_ERR_HEADERS_OVERFLOW" }) });
      },
    });
    expect(overflow.error).toBe("fetch failed (UND_ERR_HEADERS_OVERFLOW)");
  });
});

describe("probeBody", () => {
  it("fills only required fields, preferring the schema's own examples", () => {
    // Shaped like a real chat-completions listing.
    const item = listing("https://a.example/v1/chat/completions", "x", undefined, {
      method: "POST",
      input: {
        body: {
          type: "object",
          required: ["model", "messages"],
          properties: {
            model: { type: "string", enum: ["m-large", "m-small"] },
            messages: {
              type: "array",
              items: { type: "object", required: ["role", "content"], properties: { role: { enum: ["system", "user"] }, content: { type: "string" } } },
              example: [{ role: "user", content: "What is x402?" }],
            },
            temperature: { type: "number" },
          },
        },
      },
    });
    expect(probeBody(item)).toEqual({ model: "m-large", messages: [{ role: "user", content: "What is x402?" }] });
    expect(probeBody(listing("https://a.example/x", "x"))).toEqual({});
  });

  it("makes placeholders of the right type and stops at depth", () => {
    expect(exampleValue({ type: ["integer", "null"] })).toBe(1);
    expect(exampleValue({ type: "boolean" })).toBe(false);
    expect(exampleValue({ type: "array" })).toEqual([]);
    expect(exampleValue({ required: ["q"], properties: { q: { type: "string" } } })).toEqual({ q: "probe" });
    const deep: Record<string, unknown> = { type: "object", required: ["a"], properties: {} };
    (deep.properties as Record<string, unknown>).a = deep;
    expect(JSON.stringify(exampleValue(deep as never))).toBe('{"a":{"a":{"a":{"a":{}}}}}');
  });
});

describe("probeUrl", () => {
  it("fills path templates from the input schema, or a placeholder", () => {
    const withExample = listing("https://a.example/fred/series/{series_id}", "x", undefined, {
      input: { pathParams: { properties: { series_id: { type: "string", example: "CPIAUCSL" } } } },
    });
    expect(probeUrl(withExample)).toBe("https://a.example/fred/series/CPIAUCSL");
    expect(probeUrl(listing("https://a.example/coins/{id}/history", "x"))).toBe("https://a.example/coins/probe/history");
  });
});

describe("siteKey", () => {
  it("groups subdomains of one provider", () => {
    expect(siteKey("https://macro.lonestaroracle.xyz/macro")).toBe("lonestaroracle.xyz");
    expect(siteKey("https://rates.lonestaroracle.xyz/rates")).toBe("lonestaroracle.xyz");
    expect(siteKey("https://np.orthogonal.com/x")).toBe("orthogonal.com");
  });
});

describe("mapLimited", () => {
  it("keeps at most perKey tasks in flight per key and returns results in input order", async () => {
    const inFlight = new Map<string, number>();
    let maxSeen = 0;
    let maxTotal = 0;
    let running = 0;
    const items = ["a1", "a2", "a3", "a4", "b1", "b2", "c1"];
    const results = await mapLimited(items, (item) => item[0]!, 2, 4, async (item) => {
      const key = item[0]!;
      inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
      running++;
      maxSeen = Math.max(maxSeen, inFlight.get(key)!);
      maxTotal = Math.max(maxTotal, running);
      await new Promise((r) => setTimeout(r, 5));
      inFlight.set(key, inFlight.get(key)! - 1);
      running--;
      return item.toUpperCase();
    });
    expect(results).toEqual(items.map((i) => i.toUpperCase()));
    expect(maxSeen).toBe(2);
    expect(maxTotal).toBeLessThanOrEqual(4);
  });

  it("handles an empty list", async () => {
    expect(await mapLimited([], () => "k", 2, 2, async () => 1)).toEqual([]);
  });
});
