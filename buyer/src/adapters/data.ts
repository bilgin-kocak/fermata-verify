/** Shared pieces of the data-service adapters. */

import type { HttpRequest } from "../payer.ts";
import type { Question } from "../records.ts";
import type { Service } from "../services.ts";

export function getRequest(service: Service, params: readonly (readonly [string, string])[]): HttpRequest {
  if (service.method !== "GET") throw new Error(`${service.id}: this adapter calls the endpoint with GET`);
  const query = new URLSearchParams(params.map(([k, v]): [string, string] => [k, v]));
  return { url: `${service.url}?${query}`, method: "GET", headers: { accept: "application/json" } };
}

/** Refuse a question outside the families the adapter can map (services.yaml declares them). */
export function requireFamily(service: Service, question: Question, families: readonly string[]): void {
  if (!families.includes(question.family)) {
    throw new Error(`${service.id}: no mapping for family ${question.family} (it maps ${families.join(", ")})`);
  }
}

/** The text of a required spec field. */
export function specText(question: Question, field: string): string {
  const value = (question.spec as Record<string, unknown>)[field];
  if (typeof value !== "string" && typeof value !== "number") throw new Error(`question ${question.id} has no spec.${field}`);
  return String(value);
}
