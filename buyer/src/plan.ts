/**
 * The call plan and the order calls run in (docs/PROTOCOL.md, "Calls").
 *
 * - One call per (service, question in a family the service declares, repetition).
 * - The plan is sorted by service id, question id and repetition, and numbered from 1. That
 *   number n decides whether a call is sampled for a proof, so the sample does not depend on the
 *   order calls run in, or on resumes.
 * - Repetition 1 of every call runs before repetition 2. Within a repetition, calls run in
 *   ascending orderKey(seed, n).
 */

import type { Family } from "./classify.ts";
import type { Question } from "./records.ts";
import { orderKey, sampled } from "./seed.ts";

export interface PlanService {
  readonly id: string;
  readonly families: readonly Family[];
}

export interface PlannedCall {
  readonly n: number;
  readonly serviceId: string;
  readonly question: Question;
  readonly rep: number;
  readonly sampled: boolean;
}

export function tripleKey(serviceId: string, questionId: string, rep: number): string {
  return `${serviceId}\u0000${questionId}\u0000${rep}`;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function planCalls(
  services: readonly PlanService[],
  questions: readonly Question[],
  repetitions: number,
  seed: Uint8Array,
  k: number,
): PlannedCall[] {
  const ids = new Set<string>();
  for (const service of services) {
    if (ids.has(service.id)) throw new Error(`service ${service.id} is listed twice`);
    ids.add(service.id);
  }
  const questionIds = new Set<string>();
  for (const question of questions) {
    if (questionIds.has(question.id)) throw new Error(`question ${question.id} is listed twice`);
    questionIds.add(question.id);
  }
  const rows: Omit<PlannedCall, "n" | "sampled">[] = [];
  for (const service of services) {
    const families = new Set(service.families);
    for (const question of questions) {
      if (!families.has(question.family)) continue;
      for (let rep = 1; rep <= repetitions; rep++) rows.push({ serviceId: service.id, question, rep });
    }
  }
  rows.sort((a, b) => compare(a.serviceId, b.serviceId) || compare(a.question.id, b.question.id) || a.rep - b.rep);
  return rows.map((row, index) => ({ ...row, n: index + 1, sampled: sampled(seed, index + 1, k) }));
}

/** The plan in run order: all of repetition 1, then repetition 2, each by orderKey. */
export function runOrder(plan: readonly PlannedCall[], seed: Uint8Array): PlannedCall[][] {
  const reps = [...new Set(plan.map((call) => call.rep))].sort((a, b) => a - b);
  return reps.map((rep) =>
    plan
      .filter((call) => call.rep === rep)
      .map((call) => ({ call, key: orderKey(seed, call.n) }))
      .sort((a, b) => compare(a.key, b.key))
      .map(({ call }) => call),
  );
}
