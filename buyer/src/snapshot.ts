/**
 * A saved discovery run: the catalog as fetched and every probe result, so the outputs can be
 * rebuilt (after a classifier change, say) without asking the API or the providers again.
 * Kept under data/private/, which is gitignored: it is large, and only a cache.
 */

import type { DiscoveryResult } from "./discovery.ts";
import type { ProbeResult } from "./probe.ts";

export const SNAPSHOT_VERSION = 1;

export interface Snapshot extends DiscoveryResult {
  readonly version: number;
  /** When the catalog was fetched. */
  readonly generatedAt: string;
  readonly network: string;
  /** Probe results keyed by `listingKey` (method and resource). */
  readonly probes: Readonly<Record<string, ProbeResult>>;
}

export function serializeSnapshot(snapshot: Snapshot): string {
  return JSON.stringify(snapshot, (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value), 1);
}

export function parseSnapshot(text: string): Snapshot {
  const snapshot = JSON.parse(text, (key, value: unknown) =>
    key === "amountAtomic" && typeof value === "string" ? BigInt(value) : value,
  ) as Partial<Snapshot>;
  if (snapshot.version !== SNAPSHOT_VERSION || !Array.isArray(snapshot.listings) || typeof snapshot.probes !== "object") {
    throw new Error(`Not a version ${SNAPSHOT_VERSION} discovery snapshot`);
  }
  return snapshot as Snapshot;
}
