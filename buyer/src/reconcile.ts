/**
 * Dry run and reconciliation.
 *
 * - The dry run reads every service's 402 requirements for one of its planned requests, without
 *   paying and without loading a key, and prints per-service quotes and the run total against
 *   the caps.
 * - The reconciliation compares what the ledger says was paid with how the buyer's balances
 *   moved, as the AIsa study compared its ledger with the provider's balance: the Gateway
 *   balance for Gateway calls, the wallet's USDC for vanilla calls. Settlement updates from the
 *   poller say which payments completed, failed or are still open.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { atomicToUsd, usdToAtomic } from "./money.ts";
import type { ArcNetwork } from "./networks.ts";
import { type PayerDeps, quote } from "./payer.ts";
import { planCalls, tripleKey } from "./plan.ts";
import { type CallRecord, type Question, readJsonl } from "./records.ts";
import { latestRecords, type RunService } from "./runner.ts";
import { type Balances, latestSettlements } from "./settlement.ts";

export interface ServiceQuote {
  readonly service_id: string;
  readonly endpoint: string;
  readonly rail: string;
  readonly calls: number;
  /** The catalog price when the service was shortlisted, for comparison; null for mocks. */
  readonly listed_usd: string | null;
  readonly quoted_usd: string | null;
  readonly estimate_usd: string | null;
  readonly over_per_call_cap: boolean;
  readonly error: string | null;
  /** The option the quote takes from the challenge: scheme, network, amount, asset, payTo. */
  readonly requirement: unknown;
  /**
   * The decoded PAYMENT-REQUIRED challenge the quote came from. Its resource URL can echo the
   * request, and so the question asked: keep it private (`publicQuote` drops it).
   */
  readonly challenge: unknown;
}

/** The terms of a payment option that say nothing about the request: an allow-list. */
const PUBLIC_REQUIREMENT_FIELDS = ["scheme", "network", "amount", "asset", "payTo", "maxTimeoutSeconds", "extra"] as const;

/**
 * A quote without what could reveal the question: the challenge and the option's other fields
 * (sellers echo the request URL in both), and the query string of the resource URL.
 */
export function publicQuote(q: ServiceQuote): Omit<ServiceQuote, "challenge"> & { readonly resource_url: string | null; readonly networks_offered: readonly string[] } {
  const { challenge, requirement, ...rest } = q;
  const c = (challenge ?? {}) as { resource?: { url?: unknown }; accepts?: readonly { network?: unknown }[] };
  const url = typeof c.resource?.url === "string" ? c.resource.url.split("?")[0] ?? null : null;
  const networks = [...new Set((c.accepts ?? []).map((a) => String(a.network)))].sort();
  const option = (requirement ?? null) as Record<string, unknown> | null;
  const terms = option === null ? null : Object.fromEntries(PUBLIC_REQUIREMENT_FIELDS.filter((k) => k in option).map((k) => [k, option[k]]));
  return { ...rest, requirement: terms, resource_url: url, networks_offered: networks };
}

export interface DryRunReport {
  readonly network: string;
  readonly services: readonly ServiceQuote[];
  readonly calls: number;
  readonly total_usd: string;
  readonly max_price_usd: string;
  readonly max_total_usd: string;
  readonly over_run_cap: boolean;
  readonly note: string;
}

export async function dryRun(options: {
  readonly services: readonly RunService[];
  readonly questions: readonly Question[];
  readonly repetitions: number;
  readonly network: ArcNetwork;
  readonly maxPriceAtomic: bigint;
  readonly maxTotalAtomic: bigint;
  /** Listed prices by service id, shown beside the quotes. */
  readonly listed?: ReadonlyMap<string, string>;
  readonly deps: PayerDeps;
}): Promise<DryRunReport> {
  // Sampling does not matter for a quote, so any seed will do for the plan.
  const plan = planCalls(options.services, options.questions, options.repetitions, new Uint8Array(32), 10);
  const quotes: ServiceQuote[] = [];
  let total = 0n;
  for (const service of options.services) {
    const calls = plan.filter((call) => call.serviceId === service.id);
    const first = calls[0];
    const base = { service_id: service.id, endpoint: service.endpoint, rail: service.rail, calls: calls.length, listed_usd: options.listed?.get(service.id) ?? null };
    const failed = (error: string) => ({ ...base, quoted_usd: null, estimate_usd: null, over_per_call_cap: false, error, requirement: null, challenge: null });
    if (!first) {
      quotes.push(failed("no planned calls"));
      continue;
    }
    let result;
    try {
      result = await quote(service.adapter.prepare(first.question), options.network, service.rail, options.deps);
    } catch (error) {
      quotes.push(failed((error as Error).message));
      continue;
    }
    if (!result.ok) {
      quotes.push(failed(result.error));
      continue;
    }
    const price = result.quote.priceAtomic;
    const over = price > options.maxPriceAtomic;
    const estimate = over ? 0n : price * BigInt(calls.length);
    total += estimate;
    quotes.push({
      ...base,
      quoted_usd: atomicToUsd(price),
      estimate_usd: atomicToUsd(estimate),
      over_per_call_cap: over,
      error: over ? "quoted above the per-call cap: every call would be refused" : null,
      requirement: result.quote.requirement,
      challenge: result.quote.paymentRequired,
    });
  }
  return {
    network: options.network.caip2,
    services: quotes,
    calls: plan.length,
    total_usd: atomicToUsd(total),
    max_price_usd: atomicToUsd(options.maxPriceAtomic),
    max_total_usd: atomicToUsd(options.maxTotalAtomic),
    over_run_cap: total > options.maxTotalAtomic,
    note: "Each quote comes from one unpaid request per service. A price that depends on the request body can differ per call; the caps are checked again on every call before signing.",
  };
}

export function formatDryRun(report: DryRunReport): string {
  const lines = [`Dry run on ${report.network}: nothing signed, nothing paid.`, ""];
  for (const q of report.services) {
    const price = q.quoted_usd === null ? "no quote" : `$${q.quoted_usd} a call`;
    const estimate = q.estimate_usd === null ? "" : ` = $${q.estimate_usd}`;
    const listed = q.listed_usd === null ? "" : q.quoted_usd !== null && usdToAtomic(q.listed_usd) === usdToAtomic(q.quoted_usd) ? " (as listed)" : ` (listed $${q.listed_usd})`;
    lines.push(`  ${q.service_id}  ${q.rail}  ${q.calls} calls × ${price}${listed}${estimate}${q.error ? `  [${q.error}]` : ""}`);
  }
  lines.push("", `Total: ${report.calls} calls, estimated $${report.total_usd} (caps: $${report.max_price_usd} a call, $${report.max_total_usd} a run)`);
  if (report.over_run_cap) lines.push("The estimate is above the run cap: the run would stop paying when it reaches the cap.");
  lines.push(report.note);
  return lines.join("\n");
}

export interface RailReconciliation {
  /** Sum of paid_usd in the ledger for this rail. */
  readonly ledger_paid_usd: string;
  /** Of that, payments the poller saw complete, fail, or still open. */
  readonly completed_usd: string;
  readonly failed_usd: string;
  readonly open_usd: string;
  readonly balance_before_usd: string;
  readonly balance_after_usd: string;
  /** before − after. */
  readonly balance_change_usd: string;
  /** balance change − (ledger paid − failed). Zero when the ledger and the balance agree. */
  readonly difference_usd: string;
  /** Gateway only: the API's undocumented `pendingBatch`, before and after. */
  readonly pending_batch_before_usd?: string;
  readonly pending_batch_after_usd?: string;
}

export interface Reconciliation {
  readonly run_id: string;
  readonly calls: number;
  readonly by_stage: Readonly<Record<string, number>>;
  readonly by_settlement: Readonly<Record<string, number>>;
  readonly gateway: RailReconciliation;
  readonly vanilla: RailReconciliation;
  readonly before_read_at: string;
  readonly after_read_at: string;
  readonly note: string;
}

export function reconcile(runId: string, ledgerPath: string, settlementsPath: string, before: Balances, after: Balances): Reconciliation {
  const records = [...latestRecords(readJsonl<CallRecord>(ledgerPath)).values()];
  const settlements = latestSettlements(settlementsPath);
  const byStage: Record<string, number> = {};
  const bySettlement: Record<string, number> = {};
  const sums = {
    gateway: { paid: 0n, completed: 0n, failed: 0n, open: 0n },
    vanilla: { paid: 0n, completed: 0n, failed: 0n, open: 0n },
  };
  for (const record of records) {
    const stage = record.payment?.stage ?? "unknown";
    byStage[stage] = (byStage[stage] ?? 0) + 1;
    const status = settlements.get(tripleKey(record.service_id, record.question_id, record.rep))?.settlement_status ?? record.settlement_status ?? "none";
    bySettlement[status] = (bySettlement[status] ?? 0) + 1;
    if (record.scheme === null) continue;
    const paid = usdToAtomic(record.paid_usd);
    const sum = sums[record.scheme];
    sum.paid += paid;
    if (status === "completed") sum.completed += paid;
    else if (status === "failed") sum.failed += paid;
    else sum.open += paid;
  }
  const rail = (sum: (typeof sums)["gateway"], beforeAtomic: bigint, afterAtomic: bigint): RailReconciliation => {
    const change = beforeAtomic - afterAtomic;
    return {
      ledger_paid_usd: atomicToUsd(sum.paid),
      completed_usd: atomicToUsd(sum.completed),
      failed_usd: atomicToUsd(sum.failed),
      open_usd: atomicToUsd(sum.open),
      balance_before_usd: atomicToUsd(beforeAtomic),
      balance_after_usd: atomicToUsd(afterAtomic),
      balance_change_usd: atomicToUsd(change),
      difference_usd: atomicToUsd(change - (sum.paid - sum.failed)),
    };
  };
  return {
    run_id: runId,
    calls: records.length,
    by_stage: byStage,
    by_settlement: bySettlement,
    gateway: {
      ...rail(sums.gateway, before.gatewayAtomic, after.gatewayAtomic),
      pending_batch_before_usd: atomicToUsd(before.pendingBatchAtomic),
      pending_batch_after_usd: atomicToUsd(after.pendingBatchAtomic),
    },
    vanilla: rail(sums.vanilla, before.walletAtomic, after.walletAtomic),
    before_read_at: before.read_at,
    after_read_at: after.read_at,
    note:
      "The wallet balance also moves with gas, deposits and withdrawals made during the run, and a " +
      "Gateway payment that is still open may not have left the balance yet. Reconcile after the " +
      "poller reports every payment completed or failed.",
  };
}

export interface RunIdentity {
  readonly run_id: string;
  readonly buyer: string;
  readonly network: string;
  readonly created_at: string;
}

/**
 * The first run started after `run` by the same buyer on the same network, if any. Its opening
 * balance is `run`'s closing balance: it was read before that run spent anything. Reading the
 * live balance instead would charge the later run's calls to this one.
 */
export function nextRunManifest(runsDir: string, run: RunIdentity): RunIdentity | null {
  let next: RunIdentity | null = null;
  for (const entry of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    const path = join(runsDir, entry, "manifest.json");
    if (entry === run.run_id || !existsSync(path)) continue;
    const other = JSON.parse(readFileSync(path, "utf8")) as RunIdentity;
    if (other.buyer !== run.buyer || other.network !== run.network || other.created_at <= run.created_at) continue;
    if (!next || other.created_at < next.created_at) next = other;
  }
  return next;
}
