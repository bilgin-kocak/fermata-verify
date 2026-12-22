/**
 * The published results the API and MCP server read: a publication root written by
 * `fermata-bench publish` (bench/src/fermata_bench/publish.py). Read once, never written.
 *
 *   <root>/index.json          every published run; which is current for scoring and confirmation
 *   <root>/<run_id>/...        analysis.json, services.json, protocol.json, questions.jsonl,
 *                              calls.jsonl, settlements.jsonl, confirmation.json (split B only)
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const DEFAULT_ROOT = resolve(new URL("../../data/published", import.meta.url).pathname);
export const SAMPLE_ROOT = resolve(new URL("../../data/sample", import.meta.url).pathname);

export interface Interval {
  readonly estimate: number | null;
  readonly low: number | null;
  readonly high: number | null;
  readonly level: number;
  readonly questions: number;
}

export interface Cell {
  readonly service_id: string;
  readonly name: string;
  readonly family: string;
  readonly n: number;
  readonly questions: number;
  readonly correct: number;
  readonly wrong: number;
  readonly abstained: number;
  readonly no_answer: number;
  readonly wrong_period: number;
  readonly paid_not_delivered: number;
  readonly accuracy: number | null;
  readonly accuracy_fraction: string;
  readonly accuracy_interval: Interval | null;
  readonly cost_usd: string;
  readonly cost_per_correct_usd: string | null;
  readonly median_latency_s: number | null;
  readonly price_usd: { readonly listed: string | null; readonly quoted: readonly string[]; readonly paid: readonly string[] };
  readonly settlement_status: Readonly<Record<string, number>>;
}

export interface FamilyRecommendation {
  readonly ranking: readonly { readonly service_id: string; readonly qualifies: boolean }[];
  readonly qualifying: number;
  readonly pick: string | null;
  readonly pick_qualifies: boolean;
  readonly runner_up: string | null;
}

export interface Analysis {
  readonly run_id: string;
  readonly kind: string;
  readonly network: string;
  readonly split: string | null;
  readonly complete: boolean;
  readonly method: { readonly recommendation: { readonly min_accuracy: string; readonly split: string } & Readonly<Record<string, unknown>> } & Readonly<Record<string, unknown>>;
  readonly totals: Readonly<Record<string, unknown>>;
  readonly reconciliation: unknown;
  readonly cells: readonly Cell[];
  readonly services: readonly Readonly<Record<string, unknown>>[];
  readonly recommendation: Readonly<Record<string, FamilyRecommendation>> | null;
}

export interface PublishedService {
  readonly id: string;
  readonly name: string;
  readonly provider: string | null;
  readonly source: string | null;
  readonly class: string | null;
  readonly method: string | null;
  readonly resource_url: string;
  readonly docs: string | null;
  readonly families: readonly string[];
  readonly payment: {
    readonly rail: string | null;
    readonly scheme: string;
    readonly x402_version: readonly number[];
    readonly network: string;
    readonly asset: string;
    readonly asset_name: string;
    readonly pay_to: readonly string[];
    readonly batching_version: readonly string[];
    readonly quoted_usd: readonly string[];
    readonly paid_usd: readonly string[];
    readonly listed_usd: string | null;
  };
}

export interface FamilyProtocol {
  readonly questions: number;
  readonly split_a: number;
  readonly split_b: number;
  readonly unit?: string;
  readonly tolerance?: Readonly<Record<string, number>>;
  readonly asks?: Readonly<Record<string, { readonly unit: string; readonly match: string }>>;
  readonly key_source: string;
}

export interface IndexEntry {
  readonly run_id: string;
  readonly kind: string;
  readonly network: string;
  readonly explorer: string | null;
  readonly split: string | null;
  readonly run_date: string;
  readonly created_at: string;
  readonly questions: number;
  readonly calls: number;
  readonly root: string;
  readonly anchor: {
    readonly network: string;
    readonly contract: string;
    readonly tx: string;
    readonly block: number;
    readonly block_timestamp: number;
    readonly publisher: string;
    readonly uri: string;
    readonly explorer: string;
  };
  readonly path: string;
  readonly files: Readonly<Record<string, string>>;
}

export interface Index {
  readonly schema: string;
  readonly runs: readonly IndexEntry[];
  readonly scoring: string | null;
  readonly confirmation: string | null;
  /** The notary's public key, at the publication root. */
  readonly notary?: { readonly file: string; readonly sha256: string };
}

export interface Question {
  readonly id: string;
  readonly family: string;
  readonly split: string;
  readonly unit: string;
  readonly question: string;
}

export interface Call {
  readonly service_id: string;
  readonly question_id: string;
  readonly rep: number;
  readonly verdict: string | null;
  readonly settlement_status: string | null;
  readonly settlement_tx: string | null;
}

export interface Settlement {
  readonly service_id: string;
  readonly question_id: string;
  readonly rep: number;
  readonly settlement_status: string | null;
  readonly settlement_tx: string | null;
}

export interface Confirmation {
  readonly run_id: string;
  readonly source_run_id: string;
  readonly [family: string]: unknown;
}

export interface PublishedRun {
  readonly entry: IndexEntry;
  readonly analysis: Analysis;
  readonly services: readonly PublishedService[];
  readonly protocol: { readonly families: Readonly<Record<string, FamilyProtocol>>; readonly recommendation: Readonly<Record<string, unknown>> };
  readonly questions: ReadonlyMap<string, Question>;
  readonly calls: readonly Call[];
  readonly settlements: readonly Settlement[];
  readonly confirmation: Confirmation | null;
}

export interface Publication {
  /** The folder it was read from. */
  readonly root: string;
  readonly index: Index;
  readonly runs: ReadonlyMap<string, PublishedRun>;
  /** True when every run in it ran against mock sellers: the sample, not real results. */
  readonly sample: boolean;
}

function json<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function jsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as T);
}

export function loadPublication(root: string = DEFAULT_ROOT): Publication {
  const indexPath = join(root, "index.json");
  if (!existsSync(indexPath)) {
    return { root, index: { schema: "fermata-verify/published-index/1", runs: [], scoring: null, confirmation: null }, runs: new Map(), sample: false };
  }
  const index = json<Index>(indexPath);
  const runs = new Map<string, PublishedRun>();
  for (const entry of index.runs) {
    const dir = join(root, entry.path);
    const confirmationPath = join(dir, "confirmation.json");
    runs.set(entry.run_id, {
      entry,
      analysis: json<Analysis>(join(dir, "analysis.json")),
      services: json<{ services: PublishedService[] }>(join(dir, "services.json")).services,
      protocol: json(join(dir, "protocol.json")),
      questions: new Map(jsonl<Question>(join(dir, "questions.jsonl")).map((q) => [q.id, q])),
      calls: jsonl<Call>(join(dir, "calls.jsonl")),
      settlements: jsonl<Settlement>(join(dir, "settlements.jsonl")),
      confirmation: existsSync(confirmationPath) ? json<Confirmation>(confirmationPath) : null,
    });
  }
  return { root, index, runs, sample: index.runs.length > 0 && index.runs.every((r) => r.kind === "mock") };
}
