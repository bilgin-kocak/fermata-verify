/** Candidate records for the M1 shortlist: CSV rows and a readable review page. */

import { createHash } from "node:crypto";

import type { Classification } from "./classify.ts";
import type { Cell } from "./csv.ts";
import { type ArcOption, type Listing, listingKey } from "./discovery.ts";
import { atomicToUsd } from "./money.ts";
import type { ProbeResult } from "./probe.ts";

export interface Candidate {
  /** Stable id from method and resource URL, for referring to a listing in services.yaml. */
  readonly id: string;
  readonly listing: Listing;
  readonly classification: Classification;
  /** Arc USDC options as listed in the catalog. */
  readonly listed: readonly ArcOption[];
  /** The unpaid 402 probe, if one was made. */
  readonly probe: ProbeResult | null;
}

export function candidateId(listing: Listing): string {
  return `c-${createHash("sha256").update(listingKey(listing.item)).digest("hex").slice(0, 8)}`;
}

export type ProbeVerdict =
  | "not probed"
  | "confirmed"
  | "price differs"
  | "no Arc USDC option"
  | "unreadable 402"
  | "no 402"
  | "request failed";

/** Does the probe confirm an Arc USDC option at the listed price? */
export function probeVerdict(candidate: Candidate): ProbeVerdict {
  const { probe, listed } = candidate;
  if (!probe) return "not probed";
  if (probe.status === null) return "request failed";
  if (probe.status !== 402) return "no 402";
  if (probe.error) return "unreadable 402";
  if (probe.arc.length === 0) return "no Arc USDC option";
  const listedAmounts = new Set(listed.map((option) => option.amountAtomic));
  return probe.arc.some((option) => listedAmounts.has(option.amountAtomic)) ? "confirmed" : "price differs";
}

function minAmount(options: readonly ArcOption[]): bigint | null {
  return options.reduce<bigint | null>((min, o) => (min === null || o.amountAtomic < min ? o.amountAtomic : min), null);
}

/** Price as "0.025" style USD text: six decimals, trailing zeros dropped. */
export function usd(atomic: bigint | null): string {
  if (atomic === null) return "";
  return atomicToUsd(atomic).replace(/0+$/, "").replace(/\.$/, ".0");
}

function rails(options: readonly ArcOption[]): string {
  return [...new Set(options.map((o) => o.rail))].sort().join("|");
}

/** Spreadsheets cap a cell at 32,767 characters; the full schema stays in the local snapshot. */
export const MAX_SCHEMA_CHARS = 32_000;

export function compactJson(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "object" && Object.keys(value).length === 0) return "";
  const text = JSON.stringify(value);
  if (text.length <= MAX_SCHEMA_CHARS) return text;
  return `${text.slice(0, MAX_SCHEMA_CHARS)}…[truncated: ${text.length} chars in all]`;
}

export const CSV_HEADER = [
  "id",
  "provider",
  "resource",
  "method",
  "type",
  "category",
  "description",
  "price_usd",
  "rails",
  "supports_gateway",
  "supports_vanilla",
  "siwx",
  "pay_to",
  "class_suggested",
  "class_reason",
  "families_suggested",
  "relevant",
  "over_price_cap",
  "probe_verdict",
  "probe_status",
  "probe_source",
  "probe_x402_version",
  "probe_rails",
  "probe_price_usd",
  "probe_error",
  "rail_notes",
  "probe_url",
  "matched_by",
  "last_updated",
  "website",
  "docs_url",
  "openapi_url",
  "input_schema",
  "output_schema",
] as const;

export function toRow(candidate: Candidate, maxPriceAtomic: bigint): Record<(typeof CSV_HEADER)[number], Cell> {
  const { item, matchedBy } = candidate.listing;
  const metadata = item.metadata ?? {};
  const provider = metadata.provider ?? {};
  const price = minAmount(candidate.listed);
  const probe = candidate.probe;
  return {
    id: candidate.id,
    provider: provider.name,
    resource: item.resource,
    method: (metadata.method ?? "GET").toUpperCase(),
    type: item.type,
    category: provider.category,
    description: metadata.description ?? provider.description,
    price_usd: usd(price),
    rails: rails(candidate.listed),
    supports_gateway: metadata.supportsCircleGateway,
    supports_vanilla: metadata.supportsVanillax402,
    siwx: metadata.siwx,
    pay_to: [...new Set(candidate.listed.map((o) => o.payTo))].join("|"),
    class_suggested: candidate.classification.serviceClass,
    class_reason: candidate.classification.reason,
    families_suggested: candidate.classification.families.join("|"),
    relevant: candidate.classification.relevant,
    over_price_cap: price !== null && price > maxPriceAtomic,
    probe_verdict: probeVerdict(candidate),
    probe_status: probe?.status,
    probe_source: probe?.source,
    probe_x402_version: probe?.x402Version,
    probe_rails: probe ? rails(probe.arc) : "",
    probe_price_usd: probe ? usd(minAmount(probe.arc)) : "",
    probe_error: probe?.error,
    rail_notes: [...new Set([...candidate.listed, ...(probe?.arc ?? [])].map((o) => o.note).filter(Boolean))].join("; "),
    probe_url: probe?.url,
    matched_by: matchedBy.join("|"),
    last_updated: item.lastUpdated,
    website: provider.website,
    docs_url: provider.docsUrl,
    openapi_url: provider.openApiUrl,
    input_schema: compactJson(metadata.input),
    output_schema: compactJson(metadata.output),
  };
}

/** Relevant candidates first, then by provider and resource. */
export function sortCandidates(candidates: readonly Candidate[]): Candidate[] {
  return [...candidates].sort((a, b) => {
    if (a.classification.relevant !== b.classification.relevant) return a.classification.relevant ? -1 : 1;
    const pa = a.listing.item.metadata?.provider?.name ?? "";
    const pb = b.listing.item.metadata?.provider?.name ?? "";
    return pa.localeCompare(pb) || a.listing.item.resource.localeCompare(b.listing.item.resource);
  });
}

function md(text: string | undefined): string {
  return (text ?? "").replaceAll("|", "\\|").replaceAll("\n", " ").trim();
}

export interface ReviewMeta {
  readonly generatedAt: string;
  readonly network: string;
  readonly searches: ReadonlyArray<{ readonly search: string; readonly total: number }>;
  readonly maxPriceAtomic: bigint;
}

function verdictText(candidate: Candidate): string {
  const verdict = probeVerdict(candidate);
  if (verdict === "price differs") return `price differs: 402 asks ${usd(minAmount(candidate.probe?.arc ?? []))}`;
  return verdict;
}

/** A readable page of the relevant candidates for the human shortlist. */
export function renderReview(candidates: readonly Candidate[], meta: ReviewMeta): string {
  const relevant = sortCandidates(candidates).filter((c) => c.classification.relevant);
  const lines = [
    "# M1 candidates for the shortlist",
    "",
    `Generated ${meta.generatedAt} from the Circle Discovery API, \`network=${meta.network}\`.`,
    `Searches: ${meta.searches.map((s) => `\`${s.search}\` (${s.total})`).join(", ")}.`,
    "",
    `${candidates.length} unique listings were found; ${relevant.length} are listed here as relevant. Every listing,`,
    "relevant or not, is in `candidates.csv`.",
    "",
    "Class and families are **keyword suggestions**, not decisions. \"Probe\" is one unpaid request:",
    "`confirmed` means the endpoint answered 402 with an Arc USDC option at the listed price. Prices",
    `above the per-call cap of $${usd(meta.maxPriceAtomic)} are marked ⚠.`,
    "",
  ];
  for (const serviceClass of ["answer", "data"] as const) {
    const rows = relevant.filter((c) => c.classification.serviceClass === serviceClass);
    lines.push(
      `## ${serviceClass === "answer" ? "Answer" : "Data"} endpoints (${rows.length})`,
      "",
      serviceClass === "answer"
        ? "Take a natural-language question, so each could cover every family."
        : "Structured endpoints that a data adapter would map a question onto.",
      "",
      "| id | provider | endpoint | price $ | rail | probe | families | description |",
      "|----|----------|----------|---------|------|-------|----------|-------------|",
    );
    for (const c of rows) {
      const item = c.listing.item;
      const price = minAmount(c.listed);
      const priceText = `${usd(price)}${price !== null && price > meta.maxPriceAtomic ? " ⚠" : ""}`;
      const families = serviceClass === "answer" ? "all" : c.classification.families.join(", ");
      lines.push(
        `| ${c.id} | ${md(item.metadata?.provider?.name)} | \`${(item.metadata?.method ?? "GET").toUpperCase()}\` ${md(item.resource)} | ${priceText} | ${rails(c.listed)} | ${verdictText(c)} | ${families} | ${md(item.metadata?.description).slice(0, 110)} |`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
