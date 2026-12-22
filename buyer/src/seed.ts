/**
 * The seed rules, the same as `bench/src/fermata_bench/seed.py`: which calls are sampled for a
 * proof, and the order calls run in. Tests check both sides against the same vectors.
 *
 * - sampled(n): the first 4 bytes of sha256(seed ‖ u32_be(n)), read big-endian, are a multiple of
 *   k (fermata-stellar's rule; k ≤ 1 samples every call).
 * - orderKey(n): sha256("fermata-verify/order/v1\0" ‖ seed ‖ u32_be(n)).
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const SEED_BYTES = 32;
const ORDER_DOMAIN = Buffer.from("fermata-verify/order/v1\0", "utf8");

function u32be(n: number): Buffer {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error(`call number out of range: ${n}`);
  const out = Buffer.alloc(4);
  out.writeUInt32BE(n);
  return out;
}

function checkSeed(seed: Uint8Array): void {
  if (seed.length !== SEED_BYTES) throw new Error(`seed must be ${SEED_BYTES} bytes, got ${seed.length}`);
}

export function parseSeedHex(text: string): Buffer {
  const hex = text.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("seed file must hold 64 hex characters");
  return Buffer.from(hex, "hex");
}

export function readSeed(path: string | URL): Buffer {
  return parseSeedHex(readFileSync(path, "utf8"));
}

/** sha256(seed), the commitment in PROTOCOL.md. */
export function commitment(seed: Uint8Array): string {
  checkSeed(seed);
  return createHash("sha256").update(seed).digest("hex");
}

export function sampled(seed: Uint8Array, n: number, k: number): boolean {
  checkSeed(seed);
  if (k <= 1) return true;
  const digest = createHash("sha256").update(seed).update(u32be(n)).digest();
  return digest.readUInt32BE(0) % k === 0;
}

export function orderKey(seed: Uint8Array, n: number): string {
  checkSeed(seed);
  return createHash("sha256").update(ORDER_DOMAIN).update(seed).update(u32be(n)).digest("hex");
}
