/**
 * The TypeScript seed rules must give the same answers as bench/src/fermata_bench/seed.py: the
 * vectors below are the ones bench/tests/test_seed.py checks, plus the Python order for 1..10.
 */

import { describe, expect, it } from "vitest";

import { commitment, orderKey, parseSeedHex, sampled } from "../src/seed.ts";

const ZERO = Buffer.alloc(32);

describe("seed rules", () => {
  it("commits to sha256(seed)", () => {
    expect(commitment(ZERO)).toBe("66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925");
  });

  it("samples the same calls as the Python side", () => {
    const picked = [];
    for (let n = 1; n <= 100; n++) if (sampled(ZERO, n, 10)) picked.push(n);
    expect(picked).toEqual([8, 15, 32, 37, 46, 59, 76, 78, 81]);
    expect(sampled(ZERO, 5, 1)).toBe(true);
  });

  it("matches fermata-stellar's test vectors", () => {
    const a = parseSeedHex("3ef9448397ae2f99365c876d7eeecbde510d1f91bb58cf9a82ee7346daa87b4e");
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => sampled(a, n, 4))).toEqual([true, false, true, false, false, false, false, false]);
    const b = Buffer.alloc(32, 0x5c);
    expect([9, 10].map((n) => sampled(b, n, 4))).toEqual([false, false]);
  });

  it("orders calls as the Python side does", () => {
    expect(orderKey(ZERO, 1)).toBe("9164161c26b68dff099723642fb844aed3def9639757e7af990545e5114caded");
    const order = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].sort((x, y) => (orderKey(ZERO, x) < orderKey(ZERO, y) ? -1 : 1));
    expect(order).toEqual([6, 7, 4, 5, 3, 9, 1, 2, 8, 10]);
  });

  it("refuses a malformed seed", () => {
    expect(() => parseSeedHex("abc")).toThrow(/64 hex/);
    expect(() => sampled(Buffer.alloc(31), 1, 10)).toThrow(/32 bytes/);
  });
});
