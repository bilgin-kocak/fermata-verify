import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FAMILIES } from "../src/classify.ts";
import { loadPlan, parsePlan, restrictToPlan } from "../src/confirmation.ts";

const services = [
  { id: "answer", families: FAMILIES },
  { id: "cpi", families: ["cpi_12m"] as const },
  { id: "filings", families: ["tenk_filing"] as const },
];

const plan = {
  split: "B",
  source_run_id: "mainnet-a-1",
  cells: [
    { service_id: "cpi", family: "cpi_12m", role: "pick" },
    { service_id: "answer", family: "cpi_12m", role: "runner_up" },
    { service_id: "answer", family: "tenk_revenue", role: "pick" },
  ],
};

describe("the split-B confirmation plan", () => {
  it("keeps only the plan's services, each with only its planned families", () => {
    const kept = restrictToPlan(services, parsePlan(JSON.stringify(plan)));
    expect(kept.map((s) => [s.id, [...s.families]])).toEqual([
      ["answer", ["tenk_revenue", "cpi_12m"]],
      ["cpi", ["cpi_12m"]],
    ]);
  });

  it("refuses a cell the services cannot run", () => {
    const undeclared = { ...plan, cells: [{ service_id: "cpi", family: "treasury_10y" }] };
    expect(() => restrictToPlan(services, parsePlan(JSON.stringify(undeclared)))).toThrow(/does not declare/);
    const unknown = { ...plan, cells: [{ service_id: "nope", family: "cpi_12m" }] };
    expect(() => restrictToPlan(services, parsePlan(JSON.stringify(unknown)))).toThrow(/not in services.yaml/);
  });

  it("refuses a malformed plan", () => {
    expect(() => parsePlan(JSON.stringify({ ...plan, split: "" }))).toThrow(/no split/);
    expect(() => parsePlan(JSON.stringify({ ...plan, cells: [] }))).toThrow(/no cells/);
    expect(() => parsePlan(JSON.stringify({ ...plan, cells: [{ service_id: "cpi", family: "gdp" }] }))).toThrow(/unknown family/);
    expect(() => parsePlan(JSON.stringify({ ...plan, cells: [plan.cells[0], plan.cells[0]] }))).toThrow(/listed twice/);
  });

  it("records the plan file's hash", () => {
    const path = join(mkdtempSync(join(tmpdir(), "plan-")), "confirmation-plan.json");
    writeFileSync(path, JSON.stringify(plan));
    const loaded = loadPlan(path);
    expect(loaded.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(loaded.source_run_id).toBe("mainnet-a-1");
  });
});
