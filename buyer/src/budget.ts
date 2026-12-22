/**
 * The run's spending caps, enforced before anything is signed.
 *
 * Every signed payment counts against MAX_TOTAL_USD, whatever the seller later reports, because
 * once a signed authorization has left the buyer it can settle. A price is reserved before
 * signing and released only if signing itself failed (nothing left the buyer). JavaScript runs
 * this synchronously, so concurrent calls cannot both pass the check for the last dollar.
 */

import { atomicToUsd } from "./money.ts";

export class CapRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CapRefusal";
  }
}

export class Budget {
  readonly maxPriceAtomic: bigint;
  readonly maxTotalAtomic: bigint;
  private committedAtomic: bigint;

  /** `committedAtomic` is what this run already signed, from the ledger, when it resumes. */
  constructor(maxPriceAtomic: bigint, maxTotalAtomic: bigint, committedAtomic = 0n) {
    if (maxPriceAtomic <= 0n || maxTotalAtomic <= 0n) throw new Error("caps must be positive");
    this.maxPriceAtomic = maxPriceAtomic;
    this.maxTotalAtomic = maxTotalAtomic;
    this.committedAtomic = committedAtomic;
  }

  get committed(): bigint {
    return this.committedAtomic;
  }

  /** Why a price would be refused, or null if it fits both caps. */
  refusal(priceAtomic: bigint): string | null {
    if (priceAtomic < 0n) return `negative price ${priceAtomic}`;
    if (priceAtomic > this.maxPriceAtomic) {
      return `price $${atomicToUsd(priceAtomic)} is above the per-call cap $${atomicToUsd(this.maxPriceAtomic)}`;
    }
    if (this.committedAtomic + priceAtomic > this.maxTotalAtomic) {
      return (
        `$${atomicToUsd(this.committedAtomic)} already signed + $${atomicToUsd(priceAtomic)} ` +
        `would pass the run cap $${atomicToUsd(this.maxTotalAtomic)}`
      );
    }
    return null;
  }

  /** Reserve a price before signing. Throws CapRefusal instead of going over a cap. */
  reserve(priceAtomic: bigint): void {
    const reason = this.refusal(priceAtomic);
    if (reason) throw new CapRefusal(reason);
    this.committedAtomic += priceAtomic;
  }

  /** Whether a reserved price is still within both caps (the check inside the signer). */
  holds(priceAtomic: bigint): boolean {
    return priceAtomic <= this.maxPriceAtomic && this.committedAtomic <= this.maxTotalAtomic;
  }

  /** Give back a reservation whose signing failed, so nothing left the buyer. */
  release(priceAtomic: bigint): void {
    if (priceAtomic > this.committedAtomic) throw new Error("released more than was reserved");
    this.committedAtomic -= priceAtomic;
  }
}
