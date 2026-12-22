/**
 * The buyer must agree with the frozen protocol: config/protocol.json and docs/PROTOCOL.md.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { FAMILIES } from "../src/classify.ts";
import { DEFAULT_MAX_PRICE_USD, DEFAULT_MAX_TOTAL_USD } from "../src/config.ts";
import { atomicToUsd } from "../src/money.ts";
import { loadServices } from "../src/services.ts";

interface ProtocolFamily {
  readonly split_a: number;
  readonly split_b: number;
}
interface Protocol {
  readonly families: Record<string, ProtocolFamily>;
  readonly repetitions: number;
  readonly caps_usd: { readonly per_call: string; readonly per_run: string };
  readonly max_concurrent_per_service: number;
  readonly sampling: { readonly k: number };
  readonly format_instructions: Record<string, string>;
}

const PROTOCOL = JSON.parse(readFileSync(new URL("../../config/protocol.json", import.meta.url), "utf8")) as Protocol;
const PROTOCOL_MD = readFileSync(new URL("../../docs/PROTOCOL.md", import.meta.url), "utf8");
const SERVICES = loadServices(new URL("../../config/services.yaml", import.meta.url));

describe("config/protocol.json", () => {
  it("has the buyer's families, in order", () => {
    expect(Object.keys(PROTOCOL.families)).toEqual([...FAMILIES]);
  });

  it("has the buyer's default caps", () => {
    expect(PROTOCOL.caps_usd).toEqual({ per_call: DEFAULT_MAX_PRICE_USD, per_run: DEFAULT_MAX_TOTAL_USD });
    expect(PROTOCOL.max_concurrent_per_service).toBe(2);
    expect(PROTOCOL.repetitions).toBe(2);
    expect(PROTOCOL.sampling.k).toBe(10);
  });

  it("gives every answer kind a FORMAT instruction ending in an ANSWER line", () => {
    expect(Object.keys(PROTOCOL.format_instructions).sort()).toEqual(["accession", "date", "number"]);
    for (const text of Object.values(PROTOCOL.format_instructions)) {
      expect(text).toMatch(/^End your reply with one final line in exactly this form:\nANSWER: </);
      expect(text).toContain("ANSWER: unknown");
    }
  });
});

describe("docs/PROTOCOL.md", () => {
  it("lists every shortlisted service with its families and listed price", () => {
    for (const service of SERVICES.services) {
      const row = PROTOCOL_MD.split("\n").find((line) => line.startsWith(`| \`${service.id}\` |`));
      expect(row, service.id).toBeDefined();
      const families = service.families.length === FAMILIES.length ? ["all 7"] : service.families.map((f) => `\`${f}\``);
      for (const family of families) expect(row, service.id).toContain(family);
      expect(row, service.id).toContain(service.rail === "gateway" ? "Gateway" : "vanilla");
      const price = Number(row?.split("|").at(-2)?.trim());
      expect(price, service.id).toBe(Number(service.listedPriceUsd));
    }
  });

  it("states the split-A estimate the listed prices give", () => {
    let calls = 0;
    let atomic = 0n;
    for (const service of SERVICES.services) {
      const n = service.families.reduce((sum, f) => sum + (PROTOCOL.families[f]?.split_a ?? 0), 0) * PROTOCOL.repetitions;
      calls += n;
      atomic += service.listedPriceAtomic * BigInt(n);
    }
    const dollars = Number(atomicToUsd(atomic)).toFixed(2);
    expect(PROTOCOL_MD).toContain(`split A is **${calls} calls for an estimated $${dollars}**`);
  });
});
