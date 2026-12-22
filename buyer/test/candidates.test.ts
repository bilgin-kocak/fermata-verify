import { describe, expect, it } from "vitest";

import {
  type Candidate,
  CSV_HEADER,
  MAX_SCHEMA_CHARS,
  candidateId,
  compactJson,
  probeVerdict,
  renderReview,
  toRow,
  usd,
} from "../src/candidates.ts";
import { classify } from "../src/classify.ts";
import { csvField, parseCsv, parseCsvRecords, toCsv } from "../src/csv.ts";
import { type ArcOption, arcOptions } from "../src/discovery.ts";
import { NETWORKS } from "../src/networks.ts";
import type { ProbeResult } from "../src/probe.ts";
import { gatewayOption, listing } from "./fixtures.ts";

const arc = NETWORKS.arc;

function candidate(price: string, probe: Partial<ProbeResult> | null = null): Candidate {
  const item = listing("https://a.example/macro/inflation", "Monthly US Consumer Price Index history", [gatewayOption(price)]);
  const l = { item, matchedBy: ["query=cpi", "query=inflation"] };
  return {
    id: candidateId(l),
    listing: l,
    classification: classify(item),
    listed: arcOptions(item.accepts, arc),
    probe: probe && {
      url: item.resource,
      method: "GET",
      status: 402,
      source: "header",
      x402Version: 2,
      arc: [],
      error: null,
      latencyMs: 10,
      ...probe,
    },
  };
}

const option = (amountAtomic: bigint): ArcOption => ({
  rail: "gateway",
  scheme: "exact",
  amountAtomic,
  payTo: "0x1",
  extraName: "GatewayWalletBatched",
  note: "",
});

describe("probeVerdict", () => {
  it("confirms only a 402 with an Arc option at the listed price", () => {
    expect(probeVerdict(candidate("25000"))).toBe("not probed");
    expect(probeVerdict(candidate("25000", { arc: [option(25_000n)] }))).toBe("confirmed");
    expect(probeVerdict(candidate("25000", { arc: [option(30_000n)] }))).toBe("price differs");
    expect(probeVerdict(candidate("25000", { arc: [] }))).toBe("no Arc USDC option");
    expect(probeVerdict(candidate("25000", { status: 200, error: "expected 402, got 200" }))).toBe("no 402");
    expect(probeVerdict(candidate("25000", { error: "unreadable PAYMENT-REQUIRED header" }))).toBe("unreadable 402");
    expect(probeVerdict(candidate("25000", { status: null, error: "timeout" }))).toBe("request failed");
  });
});

describe("toRow", () => {
  it("fills every CSV column and flags prices above the cap", () => {
    const row = toRow(candidate("250000", { arc: [option(250_000n)] }), 100_000n);
    expect(Object.keys(row)).toEqual([...CSV_HEADER]);
    expect(row).toMatchObject({
      price_usd: "0.25",
      rails: "gateway",
      over_price_cap: true,
      class_suggested: "data",
      families_suggested: "cpi_12m",
      probe_verdict: "confirmed",
      matched_by: "query=cpi|query=inflation",
    });
    expect(toRow(candidate("25000"), 100_000n).over_price_cap).toBe(false);
  });
});

describe("candidateId", () => {
  it("is stable and depends on method and resource", () => {
    const a = { item: listing("https://a.example/x", "x"), matchedBy: [] };
    const b = { item: listing("https://a.example/x", "other words"), matchedBy: ["query=y"] };
    const c = { item: listing("https://a.example/x", "x", undefined, { method: "POST" }), matchedBy: [] };
    expect(candidateId(a)).toMatch(/^c-[0-9a-f]{8}$/);
    expect(candidateId(a)).toBe(candidateId(b));
    expect(candidateId(a)).not.toBe(candidateId(c));
  });
});

describe("usd", () => {
  it("drops trailing zeros but keeps the value exact", () => {
    expect(usd(25_000n)).toBe("0.025");
    expect(usd(14_388n)).toBe("0.014388");
    expect(usd(1_000_000n)).toBe("1.0");
    expect(usd(0n)).toBe("0.0");
    expect(usd(null)).toBe("");
  });
});

describe("compactJson", () => {
  it("leaves empty schemas blank and cuts oversized ones for spreadsheets", () => {
    expect(compactJson({})).toBe("");
    expect(compactJson(undefined)).toBe("");
    expect(compactJson({ a: 1 })).toBe('{"a":1}');
    const big = compactJson({ s: "x".repeat(40_000) });
    expect(big.length).toBeLessThan(32_767);
    expect(big.startsWith('{"s":"xxx')).toBe(true);
    expect(big).toContain(`…[truncated: ${40_008} chars in all]`);
    expect(big.indexOf("…")).toBe(MAX_SCHEMA_CHARS);
  });
});

describe("csv", () => {
  it("quotes fields with commas, quotes or line breaks", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField("two\nlines")).toBe('"two\nlines"');
    expect(csvField(null)).toBe("");
    expect(csvField(false)).toBe("false");
    expect(toCsv(["a", "b"], [{ a: 1, b: "x,y" }])).toBe('a,b\r\n1,"x,y"\r\n');
  });

  it("reads back what it writes", () => {
    const rows = [
      { a: "plain", b: 'say "hi", ok' },
      { a: "two\nlines", b: "" },
    ];
    expect(parseCsvRecords(toCsv(["a", "b"], rows))).toEqual(rows);
    expect(parseCsv("x,y\ny,z")).toEqual([["x", "y"], ["y", "z"]]);
    expect(() => parseCsv('"open')).toThrow("inside a quoted field");
  });
});

describe("renderReview", () => {
  it("lists relevant candidates with a cap warning and escapes table pipes", () => {
    const c = candidate("250000", { arc: [option(250_000n)] });
    const text = renderReview([c], { generatedAt: "2026-12-22T00:00:00Z", network: "eip155:5042", searches: [], maxPriceAtomic: 100_000n });
    expect(text).toContain(`| ${c.id} |`);
    expect(text).toContain("0.25 ⚠");
    expect(text).toContain("## Data endpoints (1)");
    expect(renderReview([candidate("1")], { generatedAt: "", network: "", searches: [], maxPriceAtomic: 1n })).not.toContain("a|b");
  });
});
