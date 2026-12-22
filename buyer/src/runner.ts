/**
 * The run: every planned call, once, with the ledger as the record of what happened.
 *
 * - Resumable. A (service, question, rep) triple with a ledger line is never called again, paid or
 *   not. A triple that was signed and journaled but has no ledger line (the process died with
 *   the request in flight) gets a ledger line saying so, counted as paid, and is not called again.
 *   `retryUnpaid` re-attempts only triples whose last record shows nothing was signed.
 * - At most `maxConcurrent` requests in flight per service; services run side by side.
 *   Repetition 1 of every call finishes before repetition 2 starts.
 * - The caps live in the Budget, which starts from what the ledger says this run already signed.
 * - Response bodies and reply text are private (data/private/runs/<run_id>/); the ledger holds
 *   the body's SHA-256. Verdict fields stay null: the Python checker fills them.
 * - A sampled call is sent through the TLSNotary prover when `prover` is set (`prover.ts`), one
 *   proof at a time across the run. Its presentation stays private too; the ledger holds its
 *   SHA-256 and `prove_status`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Adapter } from "./adapters.ts";
import { Budget } from "./budget.ts";
import type { Family } from "./classify.ts";
import { atomicToUsd, usdToAtomic } from "./money.ts";
import type { ArcNetwork } from "./networks.ts";
import { type CallOutcome, fetchSend, type HttpRequest, type PayerDeps, type PaymentSigner, payOnce, sha256Hex } from "./payer.ts";
import { type PlannedCall, planCalls, runOrder, tripleKey } from "./plan.ts";
import { createProvingSend, type Exec, type ProverConfig, spawnExec } from "./prover.ts";
import { appendJsonl, type CallRecord, type ProofDetail, type Question, readJsonl, type Scheme } from "./records.ts";

export interface RunService {
  readonly id: string;
  readonly endpoint: string;
  readonly rail: Scheme;
  readonly families: readonly Family[];
  readonly adapter: Adapter;
}

export interface RunPaths {
  /** data/runs/<run_id>/calls.jsonl */
  readonly ledger: string;
  /** data/private/runs/<run_id>/: inflight.jsonl, replies.jsonl, bodies/, presentations/ */
  readonly privateDir: string;
}

export interface RunOptions {
  readonly runId: string;
  readonly network: ArcNetwork;
  readonly services: readonly RunService[];
  readonly questions: readonly Question[];
  readonly repetitions: number;
  readonly seed: Uint8Array;
  readonly k: number;
  readonly maxPriceAtomic: bigint;
  readonly maxTotalAtomic: bigint;
  readonly maxConcurrent: number;
  /**
   * Builds the signer around the run's budget, so the signer's own check before every signature
   * sees what this run has already committed, resumes included.
   */
  readonly makeSigner: (budget: Budget) => PaymentSigner;
  readonly payer: Omit<PayerDeps, "onSigned">;
  readonly paths: RunPaths;
  readonly retryUnpaid?: boolean;
  /** Prove sampled calls with TLSNotary. Without it, sampled calls are `not_attempted`. */
  readonly prover?: { readonly config: ProverConfig; readonly exec?: Exec } | null;
  /** Stop starting calls when this aborts; calls in flight finish and are recorded. */
  readonly stop?: AbortSignal;
  readonly log?: (line: string) => void;
}

export interface RunSummary {
  readonly planned: number;
  readonly alreadyDone: number;
  readonly made: number;
  readonly interrupted: number;
  readonly byStage: Readonly<Record<string, number>>;
  readonly signedAtomic: bigint;
}

interface InflightEntry {
  readonly run_id: string;
  readonly service_id: string;
  readonly question_id: string;
  readonly rep: number;
  readonly n: number;
  readonly endpoint: string;
  readonly scheme: Scheme;
  readonly price_usd: string;
  readonly payer: string;
  readonly nonce: string | null;
  readonly network: string;
  readonly pay_to: string;
  readonly signed_at: string;
}

interface ReplyEntry {
  readonly run_id: string;
  readonly service_id: string;
  readonly question_id: string;
  readonly rep: number;
  readonly n: number;
  readonly reply: string | null;
  readonly extract_error: string | null;
}

export function runPaths(dataDir: string, runId: string): RunPaths {
  return { ledger: join(dataDir, "runs", runId, "calls.jsonl"), privateDir: join(dataDir, "private", "runs", runId) };
}

/** What a ledger record counts against the run cap. */
export function signedAtomicOf(record: CallRecord): bigint {
  return record.scheme === null ? 0n : usdToAtomic(record.quoted_usd ?? "0");
}

/** The last record per triple (a retried unpaid call has more than one). */
export function latestRecords(records: readonly CallRecord[]): Map<string, CallRecord> {
  const out = new Map<string, CallRecord>();
  for (const record of records) out.set(tripleKey(record.service_id, record.question_id, record.rep), record);
  return out;
}

function nothingSigned(record: CallRecord): boolean {
  return record.scheme === null;
}

/** A semaphore: at most `size` tasks at once. */
function limiter(size: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (active >= size) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

/** A sampled call that never reached the prover. */
function notAttempted(reason: string): ProofDetail {
  return {
    status: "not_attempted",
    reason,
    phase: null,
    attempts: 0,
    sent_without_prover: false,
    prove_ms: null,
    presentation_file: null,
    presentation_sha256: null,
    presentation_bytes: null,
    notary_key: null,
    mpc_bytes: null,
    len_sent: null,
    len_received: null,
  };
}

function toRecord(
  options: RunOptions,
  call: PlannedCall,
  service: RunService,
  outcome: CallOutcome,
  reply: { readonly text: string | null; readonly error: string | null },
  proof: ProofDetail | null,
): CallRecord {
  let error = outcome.error;
  if (!error && reply.error) error = `extract failed: ${reply.error}`;
  return {
    run_id: options.runId,
    service_id: service.id,
    endpoint: service.endpoint,
    question_id: call.question.id,
    rep: call.rep,
    n: call.n,
    scheme: outcome.scheme,
    quoted_usd: outcome.quotedAtomic === null ? null : atomicToUsd(outcome.quotedAtomic),
    paid_usd: atomicToUsd(outcome.paidAtomic),
    http_status: outcome.httpStatus,
    latency_s: outcome.latencyS === null ? null : Math.round(outcome.latencyS * 1000) / 1000,
    transaction: outcome.transaction,
    transfer_id: null,
    settlement_status: outcome.scheme === null ? null : outcome.paidAtomic === 0n ? "not_taken" : "submitted",
    settlement_tx: null,
    response_sha256: outcome.body ? sha256Hex(outcome.body) : null,
    sampled: call.sampled,
    presentation_sha256: proof?.presentation_sha256 ?? null,
    prove_status: proof?.status ?? null,
    verdict: null,
    parsed: null,
    answer_line: null,
    diagnostic: null,
    error,
    started_at: outcome.startedAt,
    finished_at: outcome.finishedAt,
    payment: {
      stage: outcome.stage,
      x402_version: outcome.x402Version,
      network: outcome.network,
      pay_to: outcome.payTo,
      payer: outcome.payer,
      nonce: outcome.nonce,
      batching_version: outcome.batchingVersion,
      payment_response: outcome.paymentResponse,
      pre_payment_attempts: outcome.preAttempts,
    },
    proof,
  };
}

function interruptedRecord(entry: InflightEntry, sampledFlag: boolean, now: string): CallRecord {
  return {
    run_id: entry.run_id,
    service_id: entry.service_id,
    endpoint: entry.endpoint,
    question_id: entry.question_id,
    rep: entry.rep,
    n: entry.n,
    scheme: entry.scheme,
    quoted_usd: entry.price_usd,
    paid_usd: entry.price_usd,
    http_status: null,
    latency_s: null,
    transaction: null,
    transfer_id: null,
    settlement_status: "submitted",
    settlement_tx: null,
    response_sha256: null,
    sampled: sampledFlag,
    presentation_sha256: null,
    prove_status: sampledFlag ? "unprovable" : null,
    verdict: null,
    parsed: null,
    answer_line: null,
    diagnostic: null,
    error: "interrupted after the payment was signed and sent; outcome unknown, counted as paid, not retried",
    started_at: entry.signed_at,
    finished_at: now,
    payment: {
      stage: "sent",
      x402_version: 2,
      network: entry.network,
      pay_to: entry.pay_to,
      payer: entry.payer,
      nonce: entry.nonce,
      batching_version: null,
      payment_response: null,
      pre_payment_attempts: 0,
    },
    proof: sampledFlag ? { ...notAttempted("interrupted after the payment was signed and sent; outcome unknown"), status: "unprovable", phase: "unknown" } : null,
  };
}

export async function runCalls(options: RunOptions): Promise<RunSummary> {
  const log = options.log ?? (() => {});
  const plan = planCalls(options.services, options.questions, options.repetitions, options.seed, options.k);
  const byTriple = new Map(plan.map((call) => [tripleKey(call.serviceId, call.question.id, call.rep), call]));
  const services = new Map(options.services.map((service) => [service.id, service]));
  const inflightPath = join(options.paths.privateDir, "inflight.jsonl");
  const repliesPath = join(options.paths.privateDir, "replies.jsonl");
  const bodiesDir = join(options.paths.privateDir, "bodies");
  mkdirSync(bodiesDir, { recursive: true });

  // The ledger must describe this plan: same triples, same numbers.
  const existing = readJsonl<CallRecord>(options.paths.ledger);
  for (const record of existing) {
    if (record.run_id !== options.runId) throw new Error(`ledger holds run ${record.run_id}, not ${options.runId}`);
    const planned = byTriple.get(tripleKey(record.service_id, record.question_id, record.rep));
    if (!planned || planned.n !== record.n) {
      throw new Error(`the plan changed: ledger call ${record.service_id} ${record.question_id} rep ${record.rep} (n=${record.n}) is not in this plan as n=${planned?.n}`);
    }
  }
  const latest = latestRecords(existing);

  // A signed call with no ledger line was in flight when the process stopped.
  let interrupted = 0;
  const finishedAt = new Date().toISOString();
  for (const entry of readJsonl<InflightEntry>(inflightPath)) {
    const key = tripleKey(entry.service_id, entry.question_id, entry.rep);
    const record = latest.get(key);
    if (record && !nothingSigned(record)) continue;
    if (record && record.started_at > entry.signed_at) continue;
    const planned = byTriple.get(key);
    const filled = interruptedRecord(entry, planned?.sampled ?? false, finishedAt);
    appendJsonl(options.paths.ledger, filled);
    latest.set(key, filled);
    interrupted++;
    log(`recorded interrupted paid call ${entry.service_id} ${entry.question_id} rep ${entry.rep}`);
  }

  let committed = 0n;
  for (const record of latest.values()) committed += signedAtomicOf(record);
  const budget = new Budget(options.maxPriceAtomic, options.maxTotalAtomic, committed);
  const signer = options.makeSigner(budget);

  const done = (call: PlannedCall) => {
    const record = latest.get(tripleKey(call.serviceId, call.question.id, call.rep));
    if (!record) return false;
    return !(options.retryUnpaid && nothingSigned(record));
  };
  const alreadyDone = plan.filter(done).length;
  const byStage: Record<string, number> = {};
  let made = 0;

  const limits = new Map(options.services.map((service) => [service.id, limiter(options.maxConcurrent)]));
  // MPC-TLS is CPU-bound and a session past setup is never retried, so proofs run one at a time.
  const proveLimit = limiter(1);
  const presentationsDir = join(options.paths.privateDir, "presentations");

  const runOne = async (call: PlannedCall): Promise<void> => {
    const service = services.get(call.serviceId);
    if (!service) throw new Error(`no service ${call.serviceId}`);
    let request: HttpRequest;
    try {
      request = service.adapter.prepare(call.question);
    } catch (error) {
      const now = new Date().toISOString();
      const outcome: CallOutcome = {
        stage: "unpaid_failed", scheme: null, quotedAtomic: null, paidAtomic: 0n, httpStatus: null, latencyS: null,
        body: null, contentType: null, transaction: null, paymentResponse: null, x402Version: null, network: null,
        payTo: null, payer: null, nonce: null, batchingVersion: null, preAttempts: 0,
        error: `adapter could not prepare the request: ${(error as Error).message}`, startedAt: now, finishedAt: now,
      };
      const proof = call.sampled ? notAttempted("no paid request: the adapter could not prepare it") : null;
      appendJsonl(options.paths.ledger, toRecord(options, call, service, outcome, { text: null, error: null }, proof));
      byStage.unpaid_failed = (byStage.unpaid_failed ?? 0) + 1;
      made++;
      return;
    }
    const proving =
      call.sampled && options.prover
        ? createProvingSend(options.prover.config, { dir: presentationsDir, n: call.n }, {
            exec: options.prover.exec ?? spawnExec,
            fallback: options.payer.sendPaid ?? fetchSend(options.payer.fetch, options.payer.now),
          })
        : null;
    const outcome = await payOnce(request, options.network, service.rail, signer, budget, {
      ...options.payer,
      ...(proving ? { sendPaid: (r: HttpRequest, h: Readonly<Record<string, string>>, t: number) => proveLimit(() => proving.send(r, h, t)) } : {}),
      onSigned: (signed) =>
        appendJsonl(inflightPath, {
          run_id: options.runId,
          service_id: service.id,
          question_id: call.question.id,
          rep: call.rep,
          n: call.n,
          endpoint: service.endpoint,
          scheme: signed.scheme,
          price_usd: atomicToUsd(signed.priceAtomic),
          payer: signed.payer,
          nonce: signed.nonce,
          network: signed.network,
          pay_to: signed.payTo,
          signed_at: new Date().toISOString(),
        } satisfies InflightEntry),
    });
    let reply: { text: string | null; error: string | null } = { text: null, error: null };
    if (outcome.body) {
      writeFileSync(join(bodiesDir, `${sha256Hex(outcome.body)}.bin`), outcome.body);
      // Only a paid answer is a reply. A service that answers without asking to be paid is
      // recorded (its body hash is kept) but has nothing to score.
      if (outcome.stage === "sent" && outcome.httpStatus !== null && outcome.httpStatus >= 200 && outcome.httpStatus < 300) {
        try {
          reply = {
            text: service.adapter.extract({ status: outcome.httpStatus, contentType: outcome.contentType, body: outcome.body }, call.question),
            error: null,
          };
        } catch (error) {
          reply = { text: null, error: (error as Error).message };
        }
      }
    }
    appendJsonl(repliesPath, {
      run_id: options.runId,
      service_id: service.id,
      question_id: call.question.id,
      rep: call.rep,
      n: call.n,
      reply: reply.text,
      extract_error: reply.error,
    } satisfies ReplyEntry);
    let proof: ProofDetail | null = null;
    if (call.sampled) {
      if (outcome.stage !== "sent") proof = notAttempted(`no paid request to prove (${outcome.stage})`);
      else if (!proving) proof = notAttempted("no prover configured for this run");
      else proof = proving.detail();
    }
    const record = toRecord(options, call, service, outcome, reply, proof);
    appendJsonl(options.paths.ledger, record);
    latest.set(tripleKey(service.id, call.question.id, call.rep), record);
    byStage[outcome.stage] = (byStage[outcome.stage] ?? 0) + 1;
    made++;
    log(
      `#${call.n} ${service.id} ${call.question.id} rep ${call.rep}: ${outcome.stage}` +
        (outcome.httpStatus !== null ? ` HTTP ${outcome.httpStatus}` : "") +
        ` paid $${record.paid_usd}` +
        (proof ? ` proof ${proof.status}${proof.reason ? ` (${proof.reason})` : ""}` : "") +
        (record.error ? ` (${record.error})` : ""),
    );
  };

  for (const repetition of runOrder(plan, options.seed)) {
    const tasks: Promise<void>[] = [];
    for (const call of repetition) {
      if (options.stop?.aborted) break;
      if (done(call)) continue;
      const limit = limits.get(call.serviceId);
      if (!limit) throw new Error(`no limiter for ${call.serviceId}`);
      tasks.push(limit(() => (options.stop?.aborted ? Promise.resolve() : runOne(call))));
    }
    await Promise.all(tasks);
    if (options.stop?.aborted) break;
  }

  return { planned: plan.length, alreadyDone, made, interrupted, byStage, signedAtomic: budget.committed };
}
