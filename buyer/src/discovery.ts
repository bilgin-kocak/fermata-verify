/**
 * Circle Agent Marketplace Discovery API: page through listings and pick out their Arc payment
 * options. Free and unauthenticated; nothing here signs or pays.
 *
 * Shapes follow developers.circle.com/agent-stack/agent-marketplace/discovery-api (checked
 * 2026-12-21, see docs/PORTING_NOTES.md rows 14 and 15).
 */

import { CIRCLE_BATCHING_NAME, supportsBatching } from "@circle-fin/x402-batching";

import type { ArcNetwork } from "./networks.ts";

export const DISCOVERY_URL = "https://api.circle.com/v2/x402/discovery/resources";
export const DISCOVERY_CATEGORY = "FINANCIAL_ANALYSIS";
export const DISCOVERY_QUERIES = [
  "sec",
  "filing",
  "10-k",
  "edgar",
  "earnings",
  "fundamentals",
  "cpi",
  "inflation",
  "treasury",
  "fred",
  "macro",
  "answer",
  "search",
] as const;
/** The API's maximum page size. */
export const PAGE_LIMIT = 200;
/**
 * A generic client name. Cloudflare in front of the API refuses some default library agents
 * (error 1010), and requests to outside services must not identify the operator.
 */
export const DEFAULT_USER_AGENT = "x402-discovery-client/0.1";

export interface PaymentRequirement {
  readonly scheme?: string;
  readonly network?: string;
  readonly asset?: string;
  /** x402 v2: atomic units as a decimal string. */
  readonly amount?: string;
  /** x402 v1 name for the same thing. */
  readonly maxAmountRequired?: string;
  readonly payTo?: string;
  readonly maxTimeoutSeconds?: number;
  readonly extra?: Record<string, unknown>;
}

export interface ProviderInfo {
  readonly name?: string;
  readonly description?: string;
  readonly category?: string;
  readonly tags?: readonly string[];
  readonly website?: string;
  readonly docsUrl?: string;
  readonly openApiUrl?: string;
}

export interface DiscoveryItem {
  readonly resource: string;
  readonly type?: string;
  readonly x402Version?: number;
  readonly lastUpdated?: string;
  readonly accepts?: readonly PaymentRequirement[];
  readonly metadata?: {
    readonly provider?: ProviderInfo;
    readonly path?: string;
    readonly method?: string;
    readonly description?: string;
    readonly mimeType?: string;
    readonly input?: unknown;
    readonly output?: unknown;
    readonly siwx?: boolean;
    readonly supportsVanillax402?: boolean;
    readonly supportsCircleGateway?: boolean;
  };
}

export interface Search {
  readonly kind: "category" | "query";
  readonly value: string;
}

export function defaultSearches(): Search[] {
  return [
    { kind: "category", value: DISCOVERY_CATEGORY },
    ...DISCOVERY_QUERIES.map((value): Search => ({ kind: "query", value })),
  ];
}

export function searchLabel(search: Search): string {
  return `${search.kind}=${search.value}`;
}

export interface HttpDeps {
  readonly fetch: typeof fetch;
  readonly userAgent?: string;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface DiscoveryDeps extends HttpDeps {
  /** Pause between page requests, to stay polite. */
  readonly delayMs?: number;
  /** Safety stop if the API never reports reaching `total`. */
  readonly maxPages?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Back off and retry on 429 and 5xx. Anything else is returned to the caller. */
export async function fetchWithBackoff(
  url: string,
  init: RequestInit,
  deps: HttpDeps,
  attempts = 4,
): Promise<Response> {
  const sleep = deps.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    const response = await deps.fetch(url, init);
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= attempts) return response;
    const retryAfter = Number(response.headers.get("retry-after"));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt);
  }
}

interface DiscoveryPage {
  readonly items: DiscoveryItem[];
  readonly pagination: { readonly limit: number; readonly offset: number; readonly total: number };
}

function asPage(body: unknown): DiscoveryPage {
  const page = body as Partial<DiscoveryPage> | null;
  if (
    !page ||
    !Array.isArray(page.items) ||
    typeof page.pagination?.total !== "number" ||
    !page.items.every((item) => typeof (item as DiscoveryItem | null)?.resource === "string")
  ) {
    throw new Error("Discovery API returned an unexpected page shape");
  }
  return page as DiscoveryPage;
}

export interface SearchResult {
  readonly search: Search;
  readonly items: DiscoveryItem[];
  readonly total: number;
  readonly pages: number;
}

/** Fetch every page of one search, raising `offset` until it reaches `total`. */
export async function fetchSearch(network: string, search: Search, deps: DiscoveryDeps): Promise<SearchResult> {
  const sleep = deps.sleep ?? defaultSleep;
  const maxPages = deps.maxPages ?? 100;
  const items: DiscoveryItem[] = [];
  let offset = 0;
  let total = 0;
  let pages = 0;
  for (;;) {
    if (pages >= maxPages) throw new Error(`${searchLabel(search)}: more than ${maxPages} pages`);
    const params = new URLSearchParams({
      network,
      [search.kind]: search.value,
      // Leave out listings that need Sign-In-With-X; the docs recommend this for automated buyers.
      siwx: "false",
      limit: String(PAGE_LIMIT),
      offset: String(offset),
    });
    const url = `${DISCOVERY_URL}?${params}`;
    const response = await fetchWithBackoff(
      url,
      { headers: { accept: "application/json", "user-agent": deps.userAgent ?? DEFAULT_USER_AGENT } },
      deps,
    );
    if (!response.ok) throw new Error(`${searchLabel(search)}: HTTP ${response.status} for ${url}`);
    const page = asPage(await response.json());
    pages++;
    total = page.pagination.total;
    items.push(...page.items);
    offset += page.items.length;
    if (page.items.length === 0 || offset >= total) break;
    if (deps.delayMs) await sleep(deps.delayMs);
  }
  return { search, items, total, pages };
}

export function listingKey(item: DiscoveryItem): string {
  return `${(item.metadata?.method ?? "GET").toUpperCase()} ${item.resource}`;
}

export interface Listing {
  readonly item: DiscoveryItem;
  /** The searches that returned this listing, e.g. "query=fred". */
  readonly matchedBy: string[];
}

export interface DiscoveryResult {
  readonly listings: Listing[];
  readonly searches: ReadonlyArray<{
    readonly search: string;
    readonly total: number;
    readonly fetched: number;
    readonly pages: number;
    /** Items repeated within this one search (pages shifting under us). */
    readonly repeats: number;
  }>;
}

/** Run every search and merge the results, keyed by method and resource URL. */
export async function discover(network: string, searches: readonly Search[], deps: DiscoveryDeps): Promise<DiscoveryResult> {
  const byKey = new Map<string, Listing>();
  const summary: Array<DiscoveryResult["searches"][number]> = [];
  for (const search of searches) {
    const result = await fetchSearch(network, search, deps);
    const label = searchLabel(search);
    const seen = new Set<string>();
    let repeats = 0;
    for (const item of result.items) {
      const key = listingKey(item);
      if (seen.has(key)) {
        repeats++;
        continue;
      }
      seen.add(key);
      const listing = byKey.get(key);
      if (listing) listing.matchedBy.push(label);
      else byKey.set(key, { item, matchedBy: [label] });
    }
    summary.push({ search: label, total: result.total, fetched: result.items.length, pages: result.pages, repeats });
    if (deps.delayMs) await (deps.sleep ?? defaultSleep)(deps.delayMs);
  }
  return { listings: [...byKey.values()], searches: summary };
}

/** How an Arc payment option is settled. */
export type Rail = "gateway" | "vanilla" | "other";

export interface ArcOption {
  readonly rail: Rail;
  readonly scheme: string;
  readonly amountAtomic: bigint;
  readonly payTo: string;
  readonly extraName: string;
  /** Why the option is "other", when it is. */
  readonly note: string;
}

/**
 * The payment options for USDC on the given Arc network.
 *
 * Both rails use scheme "exact"; `extra.name` tells them apart ("GatewayWalletBatched" for
 * Gateway, the token's EIP-712 name for a vanilla EIP-3009 transfer). An option is "gateway" only
 * if the SDK can sign it (`supportsBatching`) and its `verifyingContract` is this network's
 * GatewayWallet; anything else batched is "other", never "vanilla".
 */
export function arcOptions(accepts: readonly PaymentRequirement[] | undefined, network: ArcNetwork): ArcOption[] {
  const options: ArcOption[] = [];
  for (const requirement of accepts ?? []) {
    if (requirement.network !== network.caip2) continue;
    if (requirement.asset?.toLowerCase() !== network.usdc.toLowerCase()) continue;
    const amount = requirement.amount ?? requirement.maxAmountRequired;
    if (amount === undefined || !/^\d+$/.test(amount)) continue;
    const scheme = requirement.scheme ?? "";
    const extraName = typeof requirement.extra?.name === "string" ? requirement.extra.name : "";
    let rail: Rail;
    let note = "";
    if (extraName === CIRCLE_BATCHING_NAME) {
      const contract = requirement.extra?.verifyingContract;
      if (!supportsBatching(requirement)) {
        rail = "other";
        note = "Gateway option the SDK cannot sign";
      } else if (typeof contract !== "string" || contract.toLowerCase() !== network.gatewayWallet.toLowerCase()) {
        rail = "other";
        note = `Gateway option names verifyingContract ${String(contract)}, not this network's GatewayWallet`;
      } else {
        rail = "gateway";
      }
    } else if (scheme === "exact") {
      rail = "vanilla";
    } else {
      rail = "other";
      note = `scheme ${JSON.stringify(scheme)}`;
    }
    options.push({ rail, scheme, amountAtomic: BigInt(amount), payTo: requirement.payTo ?? "", extraName, note });
  }
  return options;
}
