/**
 * Adapters turn a question into a request for one service, and its response into reply text that
 * ends in an `ANSWER:` line, which the Python checker scores.
 *
 * - Answer adapters send the question with the protocol's FORMAT instruction (the AIsa study's,
 *   for numbers) and return the service's own text. The checker reads its last ANSWER line.
 * - Data adapters map the question's `spec` onto the endpoint, pick the value out of the response
 *   deterministically, and render `ANSWER: <value>` themselves, or `ANSWER: unknown` when the
 *   response has no such value.
 *
 * Real services get one adapter file each in M5. M3 has the adapters for the mock sellers.
 */

import type { HttpRequest } from "./payer.ts";
import { formatInstruction, type Protocol, type Question } from "./records.ts";

export interface AdapterResponse {
  readonly status: number;
  readonly contentType: string | null;
  readonly body: Buffer;
}

export interface Adapter {
  readonly kind: "answer" | "data";
  prepare(question: Question): HttpRequest;
  /** Reply text ending in an ANSWER line. Throws if the response cannot be read. */
  extract(response: AdapterResponse): string;
}

/** The text an answer service is sent: the question, then the FORMAT instruction. */
export function promptFor(protocol: Protocol, question: Question): string {
  return `${question.question}\n\n${formatInstruction(protocol, question.unit)}`;
}

export function readJson(response: AdapterResponse): unknown {
  try {
    return JSON.parse(response.body.toString("utf8"));
  } catch {
    throw new Error(`response is not JSON (HTTP ${response.status}, ${response.contentType ?? "no content type"})`);
  }
}

/** A data adapter's reply: the value it found, or unknown. */
export function renderAnswer(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "ANSWER: unknown";
  return `ANSWER: ${typeof value === "number" ? String(value) : value.trim()}`;
}

/** The series id a key uses for a question, as `bench/` builds it. Data adapters map onto it. */
export function seriesOf(question: Question): { readonly id: string; readonly period: string } {
  const spec = question.spec as Record<string, string | number>;
  if (question.family.startsWith("tenk_")) {
    const cik = String(spec.cik).padStart(10, "0");
    const metric = String(spec.metric);
    const id = question.family === "tenk_filing" ? `sec:${cik}:10-K:${metric}` : `sec:${cik}:${metric}`;
    return { id, period: String(spec.period_end) };
  }
  if (question.family === "cpi_12m") return { id: `cpi_12m:${String(spec.series)}`, period: String(spec.date) };
  return { id: `fred:${String(spec.series)}`, period: String(spec.date) };
}
