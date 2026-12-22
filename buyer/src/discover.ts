/**
 * M1 discovery: list the Arc mainnet services on Circle's Agent Marketplace that could answer our
 * question families, and read each relevant one's 402 requirements without paying.
 *
 *   pnpm -C buyer discover                 # discover, probe the relevant listings, write the files
 *   pnpm -C buyer discover --probe=none    # catalog only, no requests to providers
 *   pnpm -C buyer discover --probe=all     # probe every listing (about 1,800 requests; avoid)
 *   pnpm -C buyer discover --from data/private/discovery/<file>.json
 *                                          # rebuild from a saved run; probe only what it lacks
 *
 * Writes data/candidates.csv (every listing), data/candidates.md (the relevant ones, for the
 * shortlist) and a raw snapshot of the Discovery responses under data/private/ (gitignored).
 *
 * Read-only by construction: no key is loaded and nothing is signed. Listings are on Arc mainnet
 * because that is where the marketplace is; reading a catalog spends nothing.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { maxHeaderSize } from "node:http";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import { type Candidate, CSV_HEADER, candidateId, probeVerdict, renderReview, sortCandidates, toRow, usd } from "./candidates.ts";
import { classify } from "./classify.ts";
import { loadCaps } from "./config.ts";
import { toCsv } from "./csv.ts";
import { DEFAULT_USER_AGENT, type Listing, arcOptions, defaultSearches, discover, listingKey } from "./discovery.ts";
import { NETWORKS } from "./networks.ts";
import { type ProbeResult, mapLimited, probe402, siteKey } from "./probe.ts";
import { SNAPSHOT_VERSION, type Snapshot, parseSnapshot, serializeSnapshot } from "./snapshot.ts";

const REPO = resolve(import.meta.dirname, "../..");
/** Probes in flight per provider site. BUILD_PROMPT.md: at most 2 concurrent requests per service. */
const PER_HOST = 2;
const TOTAL_IN_FLIGHT = 6;
/** Some PAYMENT-REQUIRED headers alone are about 15 KB; Node's default for all headers is 16 KiB. */
const MIN_HEADER_BYTES = 65_536;

type ProbeMode = "relevant" | "all" | "none";

function shouldProbe(mode: ProbeMode, listing: Listing, relevant: boolean): boolean {
  if (mode === "none") return false;
  if (mode === "all") return true;
  // Only listings that can actually be paid on Arc are worth asking.
  return relevant && arcOptions(listing.item.accepts, NETWORKS.arc).length > 0;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      probe: { type: "string", default: "relevant" },
      out: { type: "string", default: "data/candidates.csv" },
      review: { type: "string", default: "data/candidates.md" },
      snapshot: { type: "string", default: "data/private/discovery" },
      from: { type: "string" },
    },
  });
  const mode = values.probe as ProbeMode;
  if (!["relevant", "all", "none"].includes(mode)) throw new Error(`--probe must be relevant, all or none`);

  if (maxHeaderSize < MIN_HEADER_BYTES) {
    console.error(
      `Warning: Node's header limit is ${maxHeaderSize} bytes; some sellers' 402 headers are larger. ` +
        `Run with --max-http-header-size=${MIN_HEADER_BYTES} (pnpm -C buyer discover does).`,
    );
  }
  const caps = loadCaps();
  const network = NETWORKS.arc;
  const userAgent = process.env.DISCOVERY_USER_AGENT?.trim() || DEFAULT_USER_AGENT;

  let snapshot: Snapshot;
  if (values.from) {
    snapshot = parseSnapshot(readFileSync(resolve(REPO, values.from), "utf8"));
    console.error(`Reusing ${values.from}: ${snapshot.listings.length} listings fetched ${snapshot.generatedAt}, ${Object.keys(snapshot.probes).length} probes`);
  } else {
    console.error(`Discovery on ${network.caip2}: ${defaultSearches().length} searches`);
    const generatedAt = new Date().toISOString();
    const result = await discover(network.caip2, defaultSearches(), { fetch, userAgent, delayMs: 250 });
    for (const s of result.searches) {
      console.error(`  ${s.search.padEnd(28)} total ${String(s.total).padStart(5)}  fetched ${s.fetched} in ${s.pages} page(s)${s.repeats ? `, ${s.repeats} repeats` : ""}`);
    }
    console.error(`${result.listings.length} unique listings`);
    snapshot = { version: SNAPSHOT_VERSION, generatedAt, network: network.caip2, ...result, probes: {} };
  }
  if (snapshot.network !== network.caip2) throw new Error(`Snapshot is for ${snapshot.network}, not ${network.caip2}`);

  const classified = snapshot.listings.map((listing) => ({ listing, classification: classify(listing.item) }));
  const toProbe = classified.filter(
    (c) => !(listingKey(c.listing.item) in snapshot.probes) && shouldProbe(mode, c.listing, c.classification.relevant),
  );
  console.error(`Probing ${toProbe.length} listing(s) unpaid (--probe=${mode}), at most ${PER_HOST} at a time per site`);
  const fresh = await mapLimited(
    toProbe,
    (c) => siteKey(c.listing.item.resource),
    PER_HOST,
    TOTAL_IN_FLIGHT,
    (c) => probe402(c.listing.item, network, { fetch, userAgent, timeoutMs: 20_000 }),
  );
  const probes: Record<string, ProbeResult> = { ...snapshot.probes };
  toProbe.forEach((c, i) => {
    const result = fresh[i];
    if (result) probes[listingKey(c.listing.item)] = result;
  });
  snapshot = { ...snapshot, probes };

  // Save only what is new: a rebuild that fetched nothing would just duplicate its input.
  let snapshotPath: string | null = null;
  if (!values.from || toProbe.length > 0) {
    snapshotPath = resolve(REPO, values.snapshot, `${new Date().toISOString().replaceAll(":", "-")}.json`);
    mkdirSync(dirname(snapshotPath), { recursive: true });
    writeFileSync(snapshotPath, serializeSnapshot(snapshot));
  }
  // A listing counts as probed only if this mode would probe it: --probe=none shows no probes.
  const probeFor = (c: (typeof classified)[number]) =>
    shouldProbe(mode, c.listing, c.classification.relevant) ? (probes[listingKey(c.listing.item)] ?? null) : null;

  const candidates: Candidate[] = sortCandidates(
    classified.map(({ listing, classification }) => ({
      id: candidateId(listing),
      listing,
      classification,
      listed: arcOptions(listing.item.accepts, network),
      probe: probeFor({ listing, classification }),
    })),
  );

  const csvPath = resolve(REPO, values.out);
  const reviewPath = resolve(REPO, values.review);
  mkdirSync(dirname(csvPath), { recursive: true });
  writeFileSync(csvPath, toCsv(CSV_HEADER, candidates.map((c) => toRow(c, caps.maxPriceAtomic))));
  writeFileSync(
    reviewPath,
    renderReview(candidates, {
      generatedAt: snapshot.generatedAt,
      network: network.caip2,
      searches: snapshot.searches,
      maxPriceAtomic: caps.maxPriceAtomic,
    }),
  );

  const verdicts = new Map<string, number>();
  for (const c of candidates) if (c.probe) verdicts.set(probeVerdict(c), (verdicts.get(probeVerdict(c)) ?? 0) + 1);
  const relevant = candidates.filter((c) => c.classification.relevant);
  console.error(
    `${relevant.length} relevant (${relevant.filter((c) => c.classification.serviceClass === "answer").length} answer, ` +
      `${relevant.filter((c) => c.classification.serviceClass === "data").length} data); per-call cap $${usd(caps.maxPriceAtomic)}`,
  );
  console.error(`Probe verdicts: ${[...verdicts].map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`);
  console.error(`Wrote ${values.out} and ${values.review}${snapshotPath ? `; snapshot ${snapshotPath.slice(REPO.length + 1)}` : ""}`);
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
