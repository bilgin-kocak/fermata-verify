/**
 * Limits on moving USDC from the buyer wallet into Gateway (`wallet deposit`).
 *
 * Gateway should hold no more than one run's budget, so a deposit may not take the Gateway
 * balance past MAX_TOTAL_USD. The wallet must also keep enough USDC for the deposit's gas (USDC is
 * gas on Arc): 0.003575 USDC for the approval and the deposit on testnet (PROGRESS.md, M3).
 */

import { atomicToUsd } from "./money.ts";

/** USDC kept back in the wallet for the approval and deposit transactions. */
export const DEPOSIT_GAS_RESERVE_ATOMIC = 50_000n; // 0.05 USDC

export interface DepositCheck {
  readonly amountAtomic: bigint;
  readonly gatewayAtomic: bigint;
  readonly walletAtomic: bigint;
  readonly maxTotalAtomic: bigint;
}

/** Why a deposit must not go ahead, or null if it may. */
export function depositRefusal(check: DepositCheck): string | null {
  const { amountAtomic, gatewayAtomic, walletAtomic, maxTotalAtomic } = check;
  if (amountAtomic <= 0n) return "deposit amount must be positive";
  if (gatewayAtomic + amountAtomic > maxTotalAtomic) {
    return (
      `Gateway would hold ${atomicToUsd(gatewayAtomic + amountAtomic)} USDC, above MAX_TOTAL_USD ` +
      `(${atomicToUsd(maxTotalAtomic)}); Gateway should hold no more than one run's budget`
    );
  }
  if (walletAtomic < amountAtomic + DEPOSIT_GAS_RESERVE_ATOMIC) {
    return (
      `the wallet holds ${atomicToUsd(walletAtomic)} USDC: not enough for ${atomicToUsd(amountAtomic)} ` +
      `plus ${atomicToUsd(DEPOSIT_GAS_RESERVE_ATOMIC)} kept back for gas`
    );
  }
  return null;
}
