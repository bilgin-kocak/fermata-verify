/**
 * USD amounts as USDC atomic units (6 decimals), with exact integer arithmetic.
 *
 * x402 payment requirements carry prices as atomic-unit strings ("10000" = $0.01), so caps are
 * compared in the same unit, as bigints, never as floats.
 */

export const USDC_DECIMALS = 6;

const SCALE = 10n ** BigInt(USDC_DECIMALS);
const DECIMAL_USD = /^(\d+)(?:\.(\d+))?$/;

/** Parse a non-negative decimal USD string ("0.10", "60", "0.000001") into atomic units. */
export function usdToAtomic(usd: string): bigint {
  const match = DECIMAL_USD.exec(usd.trim());
  if (!match) {
    throw new Error(`not a non-negative decimal USD amount: ${JSON.stringify(usd)}`);
  }
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  if (fraction.length > USDC_DECIMALS) {
    throw new Error(`more than ${USDC_DECIMALS} decimal places: ${JSON.stringify(usd)}`);
  }
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(USDC_DECIMALS, "0"));
}

/** Format atomic units as a USD string with all 6 decimals ("0.100000"). */
export function atomicToUsd(atomic: bigint): string {
  const sign = atomic < 0n ? "-" : "";
  const abs = atomic < 0n ? -atomic : atomic;
  const fraction = (abs % SCALE).toString().padStart(USDC_DECIMALS, "0");
  return `${sign}${abs / SCALE}.${fraction}`;
}
