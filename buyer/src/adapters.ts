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
 * Real services have one adapter file each in `adapters/` (M5), from their listing and the
 * provider's published docs. The mock sellers' adapters are in `mock-adapters.ts`.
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
  /**
   * Reply text ending in an ANSWER line, for the question the request was prepared from. Throws
   * if the response cannot be read.
   */
  extract(response: AdapterResponse, question: Question): string;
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

/**
 * Orthogonal's documented run envelope is `{success, priceCents, requestId, billing, data}`. Its
 * nanopayment route answered a free endpoint with the provider's own body, unwrapped (M5), so a
 * body is unwrapped only when it has that envelope's `success` flag and `data`.
 */
export function unwrapEnvelope(json: unknown): unknown {
  if (isObject(json) && typeof json.success === "boolean" && "data" in json) return json.data;
  return json;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The array at `key` in a (possibly enveloped) JSON body, or an error naming what is missing. */
export function arrayField(json: unknown, key: string): readonly Record<string, unknown>[] {
  const body = unwrapEnvelope(json);
  const rows = isObject(body) ? body[key] : undefined;
  if (!Array.isArray(rows)) throw new Error(`no ${key} array in the response`);
  return rows.filter(isObject);
}

/** A number in decimal notation, never exponent notation, with at most `digits` decimals. */
export function decimal(value: number, digits: number): string {
  if (!Number.isFinite(value)) throw new Error(`not a finite number: ${value}`);
  const fixed = value.toFixed(digits);
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

/** A figure in whole US dollars as USD millions, the unit the 10-K questions ask for. */
export function dollarsToMillions(dollars: number): string {
  return decimal(dollars / 1_000_000, 6);
}

/** Days between two YYYY-MM-DD dates, ignoring sign. */
export function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

/** The last day of the month of a YYYY-MM-DD date. */
export function monthEnd(date: string): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** The same day of the month, `months` earlier (for YYYY-MM-01 dates). */
export function monthsBefore(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 - months, d)).toISOString().slice(0, 10);
}

/**
 * The rows matching a period end, for 10-K data: those dated exactly on it, or if there are
 * none, those within 7 days (52/53-week fiscal years can be dated a few days apart).
 */
export function rowsForPeriod<T extends Record<string, unknown>>(rows: readonly T[], dateKey: string, periodEnd: string): T[] {
  const dated = rows.filter((r) => typeof r[dateKey] === "string");
  const exact = dated.filter((r) => r[dateKey] === periodEnd);
  if (exact.length > 0) return exact;
  return dated.filter((r) => daysApart(r[dateKey] as string, periodEnd) <= 7);
}

/** Text of an answer service's reply, as the service wrote it. */
export function answerText(value: unknown, what: string): string {
  if (typeof value === "string") return value;
  if (isObject(value)) return JSON.stringify(value);
  throw new Error(`no ${what} text in the response`);
}

/** A data adapter's reply: one line saying what it read, then the ANSWER line. */
export function dataReply(note: string, value: string | number | null | undefined): string {
  return `${note.replace(/\s+/g, " ").trim()}\n${renderAnswer(value)}`;
}

/** A numeric field as decimal text: numbers as they are, numeric strings trimmed, else null. */
export function numberText(value: unknown): string | null {
  if (typeof value === "number") return Number.isFinite(value) ? decimal(value, 6) : null;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) return value.trim();
  return null;
}

/** The question's spec, as the bench builds it. */
export function specOf(question: Question): Readonly<Record<string, string | number | undefined>> {
  return question.spec as Record<string, string | number | undefined>;
}

