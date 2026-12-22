import { describe, expect, it } from "vitest";

import { atomicToUsd, usdToAtomic } from "../src/money.ts";

describe("usdToAtomic", () => {
  it("converts decimal USD to 6-decimal atomic units exactly", () => {
    expect(usdToAtomic("0.10")).toBe(100_000n);
    expect(usdToAtomic("60")).toBe(60_000_000n);
    expect(usdToAtomic("0.000001")).toBe(1n);
    expect(usdToAtomic("0.01")).toBe(10_000n); // the Discovery API's "10000" example
    expect(usdToAtomic(" 1.5 ")).toBe(1_500_000n);
  });

  it("rejects anything that is not a plain non-negative decimal", () => {
    for (const bad of ["", "abc", "-1", "1e-3", "$1", "1,000", ".5", "1."]) {
      expect(() => usdToAtomic(bad)).toThrow();
    }
  });

  it("rejects more precision than USDC has", () => {
    expect(() => usdToAtomic("0.0000001")).toThrow(/decimal places/);
  });
});

describe("atomicToUsd", () => {
  it("formats with all six decimals and round-trips", () => {
    expect(atomicToUsd(100_000n)).toBe("0.100000");
    expect(atomicToUsd(1n)).toBe("0.000001");
    expect(atomicToUsd(-2_500_000n)).toBe("-2.500000");
    for (const usd of ["0.100000", "60.000000", "123.456789"]) {
      expect(atomicToUsd(usdToAtomic(usd))).toBe(usd);
    }
  });
});
