/**
 * Buyer configuration from the environment (see .env.example).
 *
 * Two safety rules live here rather than in the runner, so every entry point gets them:
 * - Mainnet is refused unless FERMATA_ALLOW_MAINNET is exactly "yes".
 * - The spending caps always have values: MAX_PRICE_USD (default 0.10) and MAX_TOTAL_USD
 *   (default 60). Enforcement before signing is the runner's job (M3); this module only parses
 *   and validates them.
 */

import { atomicToUsd, usdToAtomic } from "./money.ts";
import { type ArcNetwork, isChainName, NETWORKS } from "./networks.ts";

export const DEFAULT_CHAIN = "arcTestnet";
export const DEFAULT_MAX_PRICE_USD = "0.10";
export const DEFAULT_MAX_TOTAL_USD = "60";

export interface BuyerConfig extends SpendingCaps {
  readonly network: ArcNetwork;
  readonly rpcUrl: string;
}

export type Env = Readonly<Record<string, string | undefined>>;

function value(env: Env, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw === undefined || raw === "" ? undefined : raw;
}

function cap(env: Env, name: string, fallback: string): bigint {
  const raw = value(env, name) ?? fallback;
  let atomic: bigint;
  try {
    atomic = usdToAtomic(raw);
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`);
  }
  if (atomic <= 0n) {
    throw new Error(`${name} must be greater than zero, got ${JSON.stringify(raw)}`);
  }
  return atomic;
}

export function loadConfig(env: Env = process.env): BuyerConfig {
  const { network, rpcUrl } = loadNetwork(env);
  if (network.mainnet && value(env, "FERMATA_ALLOW_MAINNET") !== "yes") {
    throw new Error(
      'Refusing Arc mainnet: set FERMATA_ALLOW_MAINNET=yes only after the run budget is approved.',
    );
  }
  return { network, rpcUrl, ...loadCaps(env) };
}

/**
 * The network FERMATA_CHAIN picks and its RPC, without the mainnet guard: only for commands that
 * sign and spend nothing (reading balances, printing an address, making a key).
 */
export function loadNetwork(env: Env = process.env): { readonly network: ArcNetwork; readonly rpcUrl: string } {
  const chain = value(env, "FERMATA_CHAIN") ?? DEFAULT_CHAIN;
  if (!isChainName(chain)) {
    throw new Error(`FERMATA_CHAIN must be "arcTestnet" or "arc", got ${JSON.stringify(chain)}`);
  }
  const network = NETWORKS[chain];
  return { network, rpcUrl: value(env, "ARC_RPC_URL") ?? network.rpcUrl };
}

export interface SpendingCaps {
  /** Largest price accepted for one call, in USDC atomic units. */
  readonly maxPriceAtomic: bigint;
  /** Largest total spend for one run, in USDC atomic units. */
  readonly maxTotalAtomic: bigint;
}

/** The spending caps alone, for read-only tools (discovery, dry runs) that pick no network. */
export function loadCaps(env: Env = process.env): SpendingCaps {
  const maxPriceAtomic = cap(env, "MAX_PRICE_USD", DEFAULT_MAX_PRICE_USD);
  const maxTotalAtomic = cap(env, "MAX_TOTAL_USD", DEFAULT_MAX_TOTAL_USD);
  if (maxPriceAtomic > maxTotalAtomic) {
    throw new Error(
      `MAX_PRICE_USD (${atomicToUsd(maxPriceAtomic)}) is above MAX_TOTAL_USD (${atomicToUsd(maxTotalAtomic)})`,
    );
  }
  return { maxPriceAtomic, maxTotalAtomic };
}
