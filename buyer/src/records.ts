/**
 * The records a run reads and writes (BUILD_PROMPT §4), and the frozen protocol parameters.
 *
 * Records are JSON Lines. Questions and keys come from `bench/` (Python); the runner writes call
 * records. A call record's verdict fields (`verdict`, `parsed`, `answer_line`, `diagnostic`) are
 * filled by the Python checker (`fermata-bench score`), which is the only scorer: the runner
 * leaves them null.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import type { Family } from "./classify.ts";

export interface Question {
  readonly id: string;
  readonly family: Family;
  readonly split: "A" | "B";
  readonly question: string;
  readonly unit: string;
  readonly spec: Readonly<Record<string, unknown>>;
}

export type Scheme = "gateway" | "vanilla";

/** One paid (or refused, or failed) call. Field names follow BUILD_PROMPT §4 exactly. */
export interface CallRecord {
  run_id: string;
  service_id: string;
  endpoint: string;
  question_id: string;
  rep: number;
  /** The call's number in the run's plan (1-based), which decides `sampled`. */
  n: number;
  /** The rail that was paid, or null when nothing was signed. */
  scheme: Scheme | null;
  /** The price the 402 asked for, as decimal USD, or null when no 402 was read. */
  quoted_usd: string | null;
  /** What this call counts as paid, as decimal USD: "0.000000" when nothing was signed. */
  paid_usd: string;
  http_status: number | null;
  latency_s: number | null;
  /** `transaction` from the seller's PAYMENT-RESPONSE header, logged raw. */
  transaction: string | null;
  transfer_id: string | null;
  settlement_status: string | null;
  settlement_tx: string | null;
  response_sha256: string | null;
  sampled: boolean;
  /** SHA-256 of the TLSNotary presentation, when one was written (it stays private). */
  presentation_sha256: string | null;
  /** For a sampled call: "proved" (verified offline), "unprovable" or "not_attempted". Null otherwise. */
  prove_status: ProveStatus | null;
  verdict: string | null;
  parsed: unknown;
  answer_line: string | null;
  diagnostic: unknown;
  error: string | null;
  started_at: string;
  finished_at: string;
  /** Extra fields that are not in §4 but are needed to follow up the payment. */
  payment: PaymentDetail | null;
  /** Extra: how the proof of a sampled call went, with the reason when it is not "proved". */
  proof?: ProofDetail | null;
}

export type ProveStatus = "proved" | "unprovable" | "not_attempted";

/** How far a prover attempt got (`attest/src/prove.rs`), or "unknown" when it gave no result. */
export type ProvePhase = "setup" | "handshake" | "sent" | "unknown";

export interface ProofDetail {
  readonly status: ProveStatus;
  /** Why it is not "proved". */
  readonly reason: string | null;
  readonly phase: ProvePhase | null;
  /** Prover processes run; only setup failures are retried. */
  readonly attempts: number;
  /** The prover never sent the request, so it went out once with plain fetch, same header. */
  readonly sent_without_prover: boolean;
  readonly prove_ms: number | null;
  /** Relative to the run's private directory. */
  readonly presentation_file: string | null;
  readonly presentation_sha256: string | null;
  readonly presentation_bytes: number | null;
  readonly notary_key: string | null;
  /** MPC traffic between prover and notary, both ways. */
  readonly mpc_bytes: number | null;
  readonly len_sent: number | null;
  readonly len_received: number | null;
}

export interface PaymentDetail {
  /** Where the call stopped: before signing, or after the signed request was sent. */
  readonly stage: "refused" | "unpaid_failed" | "signed_not_sent" | "sent";
  readonly x402_version: number | null;
  readonly network: string | null;
  readonly pay_to: string | null;
  readonly payer: string | null;
  /** The authorization nonce, which finds a Gateway transfer when `transaction` is missing. */
  readonly nonce: string | null;
  readonly batching_version: string | null;
  /** The decoded PAYMENT-RESPONSE header, as the seller sent it. */
  readonly payment_response: unknown;
  readonly pre_payment_attempts: number;
}

export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  const lines = readFileSync(path, "utf8").split("\n");
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch (error) {
      // A torn last line (the process died mid-write) is skipped; anything else is an error.
      if (index === lines.length - 1 || (index === lines.length - 2 && lines.at(-1) === "")) continue;
      throw new Error(`${path}:${index + 1}: ${(error as Error).message}`);
    }
  }
  return out;
}

/** Append one JSON line, creating the folder. One write call, so a line is never interleaved. */
export function appendJsonl(path: string, record: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`);
}

export interface Protocol {
  readonly version: number;
  readonly seed_sha256: string;
  readonly families: Readonly<Record<string, { readonly split_a: number; readonly split_b: number; readonly unit: string }>>;
  readonly splits: Readonly<Record<string, { readonly role: string; readonly questions: number }>>;
  readonly repetitions: number;
  readonly caps_usd: { readonly per_call: string; readonly per_run: string };
  readonly max_concurrent_per_service: number;
  readonly pre_payment_attempts: number;
  readonly sampling: { readonly k: number; readonly rule: string };
  readonly answer_kinds: Readonly<Record<string, "number" | "date" | "accession">>;
  readonly format_instructions: Readonly<Record<"number" | "date" | "accession", string>>;
}

export const PROTOCOL_PATH = new URL("../../config/protocol.json", import.meta.url);

export function loadProtocol(path: string | URL = PROTOCOL_PATH): Protocol {
  return JSON.parse(readFileSync(path, "utf8")) as Protocol;
}

/** The FORMAT instruction for a question's unit (the study's, for numbers). */
export function formatInstruction(protocol: Protocol, unit: string): string {
  const kind = protocol.answer_kinds[unit];
  if (!kind) throw new Error(`no answer kind for unit ${JSON.stringify(unit)}`);
  return protocol.format_instructions[kind];
}
