/**
 * The split-B confirmation plan (docs/PROTOCOL.md, "Recommendation rule").
 *
 * "The pick and the runner-up of each family run on that family's split-B questions." A service
 * can be the pick in one family and absent from another family's pair, so the confirmation run
 * is a set of (service, family) cells, not a set of services. `fermata-bench analyze` writes the
 * cells from the split-A analysis to `data/runs/<run>/analysis/confirmation-plan.json`;
 * `run.ts --plan` keeps only those services and, for each, only those families. The manifest then
 * records the families each service ran, so the analysis plans the same calls.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { FAMILIES, type Family } from "./classify.ts";

export interface PlanCell {
  readonly service_id: string;
  readonly family: Family;
}

export interface ConfirmationPlan {
  readonly split: string;
  readonly source_run_id: string;
  readonly cells: readonly PlanCell[];
}

export interface LoadedPlan extends ConfirmationPlan {
  readonly path: string;
  readonly sha256: string;
}

export function parsePlan(text: string): ConfirmationPlan {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw.split !== "string" || raw.split === "") throw new Error("the plan has no split");
  if (typeof raw.source_run_id !== "string" || raw.source_run_id === "") throw new Error("the plan names no source run");
  if (!Array.isArray(raw.cells) || raw.cells.length === 0) throw new Error("the plan has no cells");
  const seen = new Set<string>();
  const cells = raw.cells.map((value, index): PlanCell => {
    const cell = value as Record<string, unknown>;
    if (typeof cell.service_id !== "string" || cell.service_id === "") throw new Error(`plan cell ${index + 1} has no service_id`);
    if (!FAMILIES.includes(cell.family as Family)) throw new Error(`plan cell ${index + 1} has an unknown family ${JSON.stringify(cell.family)}`);
    const key = `${cell.service_id} ${String(cell.family)}`;
    if (seen.has(key)) throw new Error(`plan cell ${key} is listed twice`);
    seen.add(key);
    return { service_id: cell.service_id, family: cell.family as Family };
  });
  return { split: raw.split, source_run_id: raw.source_run_id, cells };
}

export function loadPlan(path: string): LoadedPlan {
  const text = readFileSync(path, "utf8");
  return { ...parsePlan(text), path, sha256: createHash("sha256").update(text).digest("hex") };
}

/**
 * Keep only the plan's services, each with only the plan's families for it, in the services'
 * own order. A cell whose service is not offered, or whose family the service does not declare,
 * is an error: the plan comes from a run of these same services.
 */
export function restrictToPlan<S extends { readonly id: string; readonly families: readonly Family[] }>(
  services: readonly S[],
  plan: ConfirmationPlan,
): S[] {
  const wanted = new Map<string, Set<Family>>();
  for (const cell of plan.cells) {
    const service = services.find((s) => s.id === cell.service_id);
    if (!service) throw new Error(`the plan names ${cell.service_id}, which is not in services.yaml`);
    if (!service.families.includes(cell.family)) throw new Error(`the plan asks ${cell.service_id} for ${cell.family}, which it does not declare`);
    wanted.set(cell.service_id, (wanted.get(cell.service_id) ?? new Set()).add(cell.family));
  }
  return services
    .filter((s) => wanted.has(s.id))
    .map((s) => ({ ...s, families: s.families.filter((f) => wanted.get(s.id)?.has(f)) }));
}
