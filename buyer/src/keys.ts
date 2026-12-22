/**
 * Where keys and run data live, and how the buyer's key is loaded.
 *
 * - Testnet keys are made here and kept in data/private/testnet/ (gitignored, mode 0600). They
 *   are for Arc testnet only and are never loaded for mainnet.
 * - A mainnet key comes only from BUYER_PRIVATE_KEY in the environment: a dedicated wallet that
 *   holds no more than the approved run budget (BUILD_PROMPT §2).
 * - No key is ever printed or written to a ledger.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import type { Env } from "./config.ts";
import type { ArcNetwork } from "./networks.ts";

export const REPO_DIR = fileURLToPath(new URL("../../", import.meta.url));
export const DATA_DIR = join(REPO_DIR, "data");
export const TESTNET_KEY_DIR = join(DATA_DIR, "private", "testnet");

export type KeyRole = "buyer" | "seller";
type Hex = `0x${string}`;

const KEY = /^0x[0-9a-fA-F]{64}$/;

export function testnetKeyPath(role: KeyRole): string {
  return join(TESTNET_KEY_DIR, `${role}.key`);
}

function parseKey(text: string, where: string): Hex {
  const key = text.trim();
  if (!KEY.test(key)) throw new Error(`${where} does not hold a 32-byte hex private key`);
  return key as Hex;
}

/** Make a new testnet key; refuses to overwrite one. Returns its address only. */
export function createTestnetKey(role: KeyRole): { readonly address: string; readonly path: string } {
  const path = testnetKeyPath(role);
  if (existsSync(path)) throw new Error(`${path} already exists; not overwriting a key`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const key = generatePrivateKey();
  writeFileSync(path, `${key}\n`, { mode: 0o600, flag: "wx" });
  return { address: privateKeyToAccount(key).address, path };
}

export function readTestnetKey(role: KeyRole): Hex {
  const path = testnetKeyPath(role);
  if (!existsSync(path)) throw new Error(`no ${role} key at ${path}: run \`pnpm --filter ./buyer wallet new ${role}\` first`);
  return parseKey(readFileSync(path, "utf8"), path);
}

/** The address for a testnet key, without exposing the key. */
export function testnetAddress(role: KeyRole): string {
  return privateKeyToAccount(readTestnetKey(role)).address;
}

/** The buyer's key: BUYER_PRIVATE_KEY, or on testnet the local testnet buyer key. */
export function loadBuyerKey(network: ArcNetwork, env: Env = process.env): Hex {
  const fromEnv = env.BUYER_PRIVATE_KEY?.trim();
  if (fromEnv) return parseKey(fromEnv, "BUYER_PRIVATE_KEY");
  if (network.mainnet) throw new Error("BUYER_PRIVATE_KEY is not set; mainnet never uses the local testnet key");
  return readTestnetKey("buyer");
}
