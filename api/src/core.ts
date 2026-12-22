/**
 * The queries behind both the HTTP API and the MCP server. Read-only, over a Publication.
 *
 * - `tasks`: the question families of the current scoring run.
 * - `scores`: every (service, family) cell of a split, with its interval, cost and evidence.
 * - `recommend`: the service to use for a family. It walks the ranking the frozen rule produced
 *   for the run (docs/PROTOCOL.md) and returns the first service that also meets the caller's
 *   price and accuracy limits. It never ranks anew.
 * - `run`: one published run, its anchor and its files.
 *
 * Every answer names its run and run date: a score is a snapshot of one day.
 */

import type { Cell, PublishedRun, PublishedService, Publication } from "./publication.ts";

export const SAMPLE_NOTICE =
  "Sample data: a run on Arc testnet against local mock sellers, published to show the format. These are not results for real services.";

export class QueryError extends Error {
  readonly status: 400 | 404;
  readonly detail: unknown;
  constructor(message: string, status: 400 | 404 = 400, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export interface RunRef {
  readonly run_id: string;
  readonly kind: string;
  readonly network: string;
  readonly split: string | null;
  readonly run_date: string;
  readonly root: string;
  readonly anchor_tx: string;
  readonly anchor_url: string;
  /** The anchored run file, relative to where the publication is served. */
  readonly run_file: string;
}

export interface TxLink {
  readonly tx: string;
  readonly url: string;
}

function runRef(run: PublishedRun): RunRef {
  const e = run.entry;
  return {
    run_id: e.run_id,
    kind: e.kind,
    network: e.network,
    split: e.split,
    run_date: e.run_date,
    root: e.root,
    anchor_tx: e.anchor.tx,
    anchor_url: e.anchor.explorer,
    run_file: `/data/${e.path}run.json`,
  };
}

function notice(pub: Publication): { notice?: string } {
  return pub.sample ? { notice: SAMPLE_NOTICE } : {};
}

function scoringRun(pub: Publication): PublishedRun {
  const run = pub.index.scoring ? pub.runs.get(pub.index.scoring) : undefined;
  if (!run) throw new QueryError("no run has been published yet", 404);
  return run;
}

function runForSplit(pub: Publication, split: string): PublishedRun {
  if (split === "A") return scoringRun(pub);
  if (split === "B") {
    const run = pub.index.confirmation ? pub.runs.get(pub.index.confirmation) : undefined;
    if (!run) throw new QueryError("no split-B (confirmation) run has been published yet", 404);
    return run;
  }
  throw new QueryError(`split must be A (scoring) or B (confirmation), not ${JSON.stringify(split)}`);
}

function families(run: PublishedRun): string[] {
  const present = new Set(run.analysis.cells.map((c) => c.family));
  const order = Object.keys(run.protocol.families);
  return [...present].sort((a, b) => (order.indexOf(a) - order.indexOf(b)) || a.localeCompare(b));
}

function requireFamily(run: PublishedRun, family: string | undefined): string {
  if (!family) throw new QueryError("family is required", 400, { families: families(run) });
  if (!families(run).includes(family)) throw new QueryError(`run ${run.entry.run_id} scored no family ${JSON.stringify(family)}`, 404, { families: families(run) });
  return family;
}

// --- money ----------------------------------------------------------------------------------------

/** Decimal USD to atomic USDC units (6 decimals), exactly. */
export function usdAtomic(value: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value);
  if (!m) throw new QueryError(`not a USD amount with at most 6 decimals: ${JSON.stringify(value)}`);
  return BigInt(m[1] as string) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
}

function usd(atomic: bigint): string {
  return `${atomic / 1_000_000n}.${(atomic % 1_000_000n).toString().padStart(6, "0")}`;
}

/** The highest price the run paid for the cell, else the highest quoted, else the listed price. */
export function priceOf(cell: Cell): string | null {
  const pick = (values: readonly string[]): string | null =>
    values.length === 0 ? null : usd(values.map(usdAtomic).reduce((a, b) => (a > b ? a : b)));
  return pick(cell.price_usd.paid) ?? pick(cell.price_usd.quoted) ?? cell.price_usd.listed;
}

// --- evidence -------------------------------------------------------------------------------------

function settlementTxs(run: PublishedRun, serviceId: string, family: string): TxLink[] {
  const explorer = run.entry.explorer ?? run.entry.anchor.explorer.replace(/\/tx\/.*$/, "");
  const txs = new Set<string>();
  const rows = run.settlements.length > 0 ? run.settlements : run.calls;
  for (const row of rows) {
    if (row.service_id !== serviceId || !row.settlement_tx) continue;
    if (run.questions.get(row.question_id)?.family !== family) continue;
    txs.add(row.settlement_tx);
  }
  return [...txs].sort().map((tx) => ({ tx, url: `${explorer}/tx/${tx}` }));
}

function rankOf(run: PublishedRun, serviceId: string, family: string): { rank: number | null; qualifies: boolean | null } {
  const ranking = run.analysis.recommendation?.[family]?.ranking ?? [];
  const i = ranking.findIndex((r) => r.service_id === serviceId);
  return i < 0 ? { rank: null, qualifies: null } : { rank: i + 1, qualifies: ranking[i]?.qualifies ?? null };
}

function serviceOf(run: PublishedRun, serviceId: string): PublishedService | undefined {
  return run.services.find((s) => s.id === serviceId);
}

// --- queries --------------------------------------------------------------------------------------

export function tasks(pub: Publication) {
  const run = scoringRun(pub);
  return {
    ...notice(pub),
    run: runRef(run),
    tasks: families(run).map((family) => {
      const p = run.protocol.families[family];
      const rec = run.analysis.recommendation?.[family];
      return {
        family,
        unit: p?.unit ?? null,
        asks: p?.asks ?? null,
        tolerance: p?.tolerance ?? null,
        key_source: p?.key_source ?? null,
        questions: [...run.questions.values()].filter((q) => q.family === family).length,
        services_scored: run.analysis.cells.filter((c) => c.family === family).map((c) => c.service_id).sort(),
        pick: rec?.pick ?? null,
        runner_up: rec?.runner_up ?? null,
      };
    }),
  };
}

function score(run: PublishedRun, cell: Cell) {
  const { rank, qualifies } = rankOf(run, cell.service_id, cell.family);
  const interval = cell.accuracy_interval;
  return {
    service_id: cell.service_id,
    name: serviceOf(run, cell.service_id)?.name ?? cell.name,
    family: cell.family,
    run_id: run.entry.run_id,
    run_date: run.entry.run_date,
    calls: cell.n,
    questions: cell.questions,
    correct: cell.correct,
    wrong: cell.wrong,
    abstained: cell.abstained,
    no_answer: cell.no_answer,
    wrong_period: cell.wrong_period,
    accuracy: cell.accuracy,
    accuracy_interval: interval ? { low: interval.low, high: interval.high, level: interval.level } : null,
    cost_usd: cell.cost_usd,
    cost_per_correct_usd: cell.cost_per_correct_usd,
    median_latency_s: cell.median_latency_s,
    price_usd: priceOf(cell),
    rank,
    qualifies,
    settlement_txs: settlementTxs(run, cell.service_id, cell.family),
  };
}

export function scores(pub: Publication, query: { family?: string | undefined; split?: string | undefined }) {
  const split = query.split ?? "A";
  const run = runForSplit(pub, split);
  const family = query.family === undefined ? undefined : requireFamily(run, query.family);
  const order = families(run);
  const cells = run.analysis.cells
    .filter((c) => family === undefined || c.family === family)
    .map((c) => score(run, c))
    .sort((a, b) => (order.indexOf(a.family) - order.indexOf(b.family)) || ((a.rank ?? 1e9) - (b.rank ?? 1e9)) || a.service_id.localeCompare(b.service_id));
  return { ...notice(pub), run: runRef(run), split, family: family ?? null, scores: cells };
}

/** Where a service stands in the published split-B confirmation of a family. */
export function confirmationOf(pub: Publication, family: string, serviceId: string): { status: string; run_id: string | null } {
  const run = pub.index.confirmation ? pub.runs.get(pub.index.confirmation) : undefined;
  const entry = run?.confirmation?.[family] as { status?: string; pick?: string; runner_up?: string } | undefined;
  if (!run || !entry) return { status: "pending: no split-B run published yet", run_id: null };
  if (entry.pick === serviceId) return { status: entry.status ?? "unknown", run_id: run.entry.run_id };
  if (entry.runner_up === serviceId) return { status: "runner-up in the confirmation", run_id: run.entry.run_id };
  return { status: "not part of the confirmation: only the pick and the runner-up are rerun on split B", run_id: run.entry.run_id };
}

export interface RecommendQuery {
  readonly family?: string | undefined;
  readonly max_price_usd?: string | undefined;
  readonly min_accuracy?: string | number | undefined;
}

export function recommend(pub: Publication, query: RecommendQuery) {
  const run = scoringRun(pub);
  const family = requireFamily(run, query.family);
  const rec = run.analysis.recommendation?.[family];
  if (!rec) throw new QueryError(`run ${run.entry.run_id} has no recommendation for ${family}`, 404);
  const ruleMin = Number(run.analysis.method.recommendation.min_accuracy);
  const minAccuracy = query.min_accuracy === undefined || query.min_accuracy === "" ? ruleMin : Number(query.min_accuracy);
  if (!Number.isFinite(minAccuracy) || minAccuracy < 0 || minAccuracy > 1) throw new QueryError("min_accuracy must be a number from 0 to 1");
  const maxPrice = query.max_price_usd === undefined || query.max_price_usd === "" ? null : usdAtomic(query.max_price_usd);

  const considered = rec.ranking.map((entry, i) => {
    const cell = run.analysis.cells.find((c) => c.service_id === entry.service_id && c.family === family);
    const price = cell ? priceOf(cell) : null;
    const reasons: string[] = [];
    if (!cell || cell.accuracy === null || cell.accuracy < minAccuracy) reasons.push(`accuracy below ${minAccuracy}`);
    if (maxPrice !== null && (price === null || usdAtomic(price) > maxPrice)) reasons.push(`price above ${usd(maxPrice)} USD`);
    return { service_id: entry.service_id, rank: i + 1, qualifies: entry.qualifies, accuracy: cell?.accuracy ?? null, price_usd: price, meets_limits: reasons.length === 0, reasons };
  });
  const chosen = considered.find((c) => c.meets_limits);
  const base = {
    ...notice(pub),
    run: runRef(run),
    family,
    limits: { max_price_usd: maxPrice === null ? null : usd(maxPrice), min_accuracy: minAccuracy, rule_min_accuracy: ruleMin },
    published_pick: rec.pick,
    considered,
  };
  if (!chosen) return { ...base, recommendation: null, reason: "no scored service meets these limits" };

  const cell = run.analysis.cells.find((c) => c.service_id === chosen.service_id && c.family === family) as Cell;
  const service = serviceOf(run, chosen.service_id);
  const price = chosen.price_usd;
  const s = score(run, cell);
  return {
    ...base,
    recommendation: {
      service: {
        id: chosen.service_id,
        name: service?.name ?? cell.name,
        provider: service?.provider ?? null,
        class: service?.class ?? null,
        method: service?.method ?? null,
        resource_url: service?.resource_url ?? null,
        docs: service?.docs ?? null,
      },
      payment: service
        ? {
            scheme: service.payment.scheme,
            network: service.payment.network,
            asset: service.payment.asset,
            asset_name: service.payment.asset_name,
            pay_to: service.payment.pay_to,
            x402_version: service.payment.x402_version,
            rail: service.payment.rail,
            price_usd: price,
            amount: price === null ? null : usdAtomic(price).toString(),
            max_amount_usd: price,
            note: `The price is the highest this run paid (${run.entry.run_date}). The seller's live 402 is what you sign: read it, and refuse to pay more than max_amount_usd.`,
          }
        : null,
      is_published_pick: chosen.service_id === rec.pick,
      score: {
        accuracy: s.accuracy,
        accuracy_interval: s.accuracy_interval,
        correct: s.correct,
        calls: s.calls,
        cost_per_correct_usd: s.cost_per_correct_usd,
        median_latency_s: s.median_latency_s,
        rank: s.rank,
        qualifies: s.qualifies,
      },
      confirmation: confirmationOf(pub, family, chosen.service_id),
      evidence: {
        run_id: run.entry.run_id,
        run_date: run.entry.run_date,
        root: run.entry.root,
        anchor_tx: run.entry.anchor.tx,
        anchor_url: run.entry.anchor.explorer,
        run_file: `/data/${run.entry.path}run.json`,
        calls: `/data/${run.entry.path}calls.jsonl`,
        settlement_txs: s.settlement_txs,
      },
    },
  };
}

export function run(pub: Publication, id: string) {
  const found = pub.runs.get(id);
  if (!found) throw new QueryError(`no published run ${JSON.stringify(id)}`, 404, { runs: [...pub.runs.keys()] });
  const e = found.entry;
  return {
    ...notice(pub),
    run: runRef(found),
    role: pub.index.scoring === id ? "scoring" : pub.index.confirmation === id ? "confirmation" : "earlier",
    created_at: e.created_at,
    questions: e.questions,
    calls: e.calls,
    complete: found.analysis.complete,
    totals: found.analysis.totals,
    reconciliation: found.analysis.reconciliation,
    anchor: e.anchor,
    confirmation: found.confirmation,
    files: Object.entries(e.files).map(([name, sha256]) => ({ name, sha256, url: `/data/${e.path}${name}` })),
  };
}

export function runs(pub: Publication) {
  return {
    ...notice(pub),
    scoring: pub.index.scoring,
    confirmation: pub.index.confirmation,
    runs: pub.index.runs.map((e) => ({ run_id: e.run_id, kind: e.kind, network: e.network, split: e.split, run_date: e.run_date, anchor_url: e.anchor.explorer, url: `/v1/runs/${e.run_id}` })),
  };
}
