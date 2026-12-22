import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { FAMILIES } from "../src/classify.ts";
import { DEFAULT_MAX_PRICE_USD } from "../src/config.ts";
import { parseCsvRecords } from "../src/csv.ts";
import { usdToAtomic } from "../src/money.ts";
import { NETWORKS } from "../src/networks.ts";
import { familyCoverage, loadServices, parseServices } from "../src/services.ts";

const SERVICES = new URL("../../config/services.yaml", import.meta.url);
const CANDIDATES = new URL("../../data/candidates.csv", import.meta.url);

describe("config/services.yaml", () => {
  const config = loadServices(SERVICES);
  const candidates = new Map(parseCsvRecords(readFileSync(CANDIDATES, "utf8")).map((row) => [row.id, row]));

  it("is the shortlist on Arc mainnet: 9 services, less c-f07da905 (amendment 1)", () => {
    expect(config.network).toBe(NETWORKS.arc.caip2);
    expect(config.services).toHaveLength(8);
    expect(config.services.map((s) => s.id)).not.toContain("c-f07da905");
  });

  it("matches the discovery record of every service it lists", () => {
    for (const service of config.services) {
      const row = candidates.get(service.id);
      expect(row, service.id).toBeDefined();
      expect(
        { provider: service.provider, method: service.method, url: service.url, rail: service.rail, price: service.listedPriceAtomic },
        service.id,
      ).toEqual({
        provider: row?.provider,
        method: row?.method,
        url: row?.resource,
        rail: row?.rails,
        price: usdToAtomic(row?.price_usd ?? ""),
      });
      // Each one answered the unpaid probe with an Arc USDC option at that price.
      expect(row?.probe_verdict, service.id).toBe("confirmed");
      expect(row?.class_suggested, service.id).toBe(service.class);
    }
  });

  it("covers every family, mortgage_30y through one service only", () => {
    const { covered, uncovered } = familyCoverage(config);
    expect(uncovered).toEqual([]);
    const dataOnly = (family: (typeof FAMILIES)[number]) =>
      (covered.get(family) ?? []).filter((id) => config.services.find((s) => s.id === id)?.class === "data");
    expect(dataOnly("mortgage_30y")).toEqual(["c-03cdf0a3"]);
    for (const family of FAMILIES) expect(dataOnly(family).length, family).toBeGreaterThan(0);
  });

  it("lists no price above the default per-call cap", () => {
    for (const service of config.services) {
      expect(service.listedPriceAtomic <= usdToAtomic(DEFAULT_MAX_PRICE_USD), service.id).toBe(true);
    }
  });
});

describe("parseServices", () => {
  const entry = (overrides: Record<string, string> = {}) => {
    const fields: Record<string, string> = {
      id: "c-0000000a",
      name: "A",
      provider: "P",
      source: "S",
      class: "data",
      method: "GET",
      url: "https://a.example/x",
      rail: "gateway",
      listed_price_usd: '"0.01"',
      docs: "https://a.example/docs",
      families: "[cpi_12m]",
      ...overrides,
    };
    return "  - " + Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join("\n    ");
  };
  const file = (entries: string[]) => `version: 1\nnetwork: eip155:5042\nservices:\n${entries.join("\n")}\n`;
  const five = (first: string) =>
    file([first, ...[1, 2, 3, 4].map((n) => entry({ id: `c-0000000${n}`, url: `https://a.example/${n}` }))]);

  it("accepts a valid file and orders families canonically", () => {
    const config = parseServices(five(entry({ families: "[fed_funds, cpi_12m]" })));
    expect(config.services[0]?.families).toEqual(["cpi_12m", "fed_funds"]);
    expect(config.services[0]?.listedPriceAtomic).toBe(10_000n);
  });

  it.each([
    [{ families: "[cpi]" }, 'unknown family "cpi"'],
    [{ families: "[]" }, "families must be a non-empty list"],
    [{ families: "[cpi_12m, cpi_12m]" }, "duplicates"],
    [{ url: "http://a.example/x" }, "must use https"],
    [{ rail: "card" }, "rail must be one of gateway, vanilla"],
    [{ method: "PATCH" }, "method must be one of GET, POST"],
    [{ class: "answer" }, "an answer service claims every family"],
    [{ listed_price_usd: '"0.0000001"' }, "listed_price_usd"],
    [{ id: "svc-1" }, "candidate id"],
    [{ colour: "red" }, 'unknown field "colour"'],
  ])("rejects %o", (overrides, message) => {
    expect(() => parseServices(five(entry(overrides)))).toThrow(message);
  });

  it("rejects too few services, duplicates and the wrong version", () => {
    expect(() => parseServices(file([entry()]))).toThrow("pick 5 to 10 services, found 1");
    expect(() => parseServices(five(entry({ id: "c-00000001" })))).toThrow("listed twice");
    expect(() => parseServices(five(entry()).replace("version: 1", "version: 2"))).toThrow("version must be 1");
  });
});
