import { describe, expect, it } from "vitest";

import { priceOf, QueryError, recommend, run, SAMPLE_NOTICE, scores, tasks, usdAtomic } from "../src/core.ts";
import { loadPublication, type Publication, type PublishedRun, SAMPLE_ROOT } from "../src/publication.ts";

const pub = loadPublication(SAMPLE_ROOT);

/** The sample with a made-up split-B run that confirms tenk_revenue's pick. */
function withConfirmation(status: string): Publication {
  const a = pub.runs.get("testnet-m4-2") as PublishedRun;
  const b: PublishedRun = {
    ...a,
    entry: { ...a.entry, run_id: "fake-b", split: "B" },
    confirmation: { run_id: "fake-b", source_run_id: "testnet-m4-2", tenk_revenue: { status, pick: "mock-data", runner_up: "mock-answer-tls13" } },
  };
  return { ...pub, index: { ...pub.index, confirmation: "fake-b" }, runs: new Map([...pub.runs, ["fake-b", b]]) };
}

describe("the sample publication", () => {
  it("is marked as a sample in every answer", () => {
    expect(pub.sample).toBe(true);
    for (const answer of [tasks(pub), scores(pub, {}), recommend(pub, { family: "tenk_revenue" }), run(pub, "testnet-m4-2")]) {
      expect(answer.notice).toBe(SAMPLE_NOTICE);
      expect(answer.run.run_date).toBe("2026-12-22");
    }
  });
});

describe("tasks and scores", () => {
  it("lists the families the run scored, with the protocol's unit and key source", () => {
    const t = tasks(pub).tasks;
    expect(t.map((x) => x.family)).toEqual(["tenk_revenue", "tenk_net_income", "tenk_filing", "treasury_10y", "fed_funds"]);
    const revenue = t[0];
    expect(revenue).toMatchObject({ unit: "USD millions", tolerance: { rel: 0.005 }, questions: 1, pick: "mock-data" });
    expect(revenue?.services_scored).toHaveLength(5);
  });

  it("gives each cell its interval, cost, rank, run date and settlement links", () => {
    const s = scores(pub, { family: "tenk_revenue" });
    expect(s.scores.map((x) => x.rank)).toEqual([1, 2, 3, 4, 5]);
    const top = s.scores[0];
    expect(top).toMatchObject({ service_id: "mock-data", accuracy: 1, cost_per_correct_usd: "0.001000", price_usd: "0.001000", qualifies: true, run_date: "2026-12-22" });
    expect(top?.accuracy_interval).toEqual({ low: 1, high: 1, level: 0.95 });
    expect(top?.settlement_txs.length).toBeGreaterThan(0);
    for (const link of top?.settlement_txs ?? []) expect(link.url).toBe(`https://explorer.testnet.arc.io/tx/${link.tx}`);
  });

  it("refuses an unknown family or split, and a split B that is not published", () => {
    expect(() => scores(pub, { family: "nope" })).toThrow(QueryError);
    expect(() => scores(pub, { split: "C" })).toThrow(/split must be A/);
    expect(() => scores(pub, { split: "B" })).toThrow(/no split-B/);
  });
});

describe("recommend", () => {
  it("returns the published pick with its resource URL, payment terms and evidence", () => {
    const r = recommend(pub, { family: "tenk_revenue" });
    expect(r.published_pick).toBe("mock-data");
    const rec = r.recommendation;
    expect(rec?.service).toMatchObject({ id: "mock-data", method: "GET", resource_url: "https://localhost:4443/data" });
    expect(rec?.payment).toMatchObject({ network: "eip155:5042002", asset: "0x3600000000000000000000000000000000000000", price_usd: "0.001000", amount: "1000", max_amount_usd: "0.001000" });
    expect(rec?.is_published_pick).toBe(true);
    expect(rec?.evidence.anchor_url).toBe(r.run.anchor_url);
    expect(rec?.confirmation.status).toMatch(/pending/);
  });

  it("walks the published ranking and skips services outside the caller's limits", () => {
    const r = recommend(pub, { family: "tenk_revenue", max_price_usd: "0.0005" });
    expect(r.recommendation).toBeNull();
    expect(r.considered.every((c) => c.reasons.some((why) => why.startsWith("price above")))).toBe(true);
    const lower = recommend(pub, { family: "fed_funds", min_accuracy: 0 });
    expect(lower.recommendation?.service.id).toBe(lower.published_pick);
  });

  it("never ranks anew: the first service meeting the limits in the published order wins", () => {
    const r = recommend(pub, { family: "tenk_revenue", min_accuracy: "1" });
    const firstOk = r.considered.find((c) => c.meets_limits);
    expect(r.recommendation?.service.id).toBe(firstOk?.service_id);
    expect(r.considered.map((c) => c.service_id)).toEqual(scores(pub, { family: "tenk_revenue" }).scores.map((s) => s.service_id));
  });

  it("reports the split-B confirmation of the pick once one is published", () => {
    expect(recommend(withConfirmation("confirmed"), { family: "tenk_revenue" }).recommendation?.confirmation).toEqual({ status: "confirmed", run_id: "fake-b" });
    expect(recommend(withConfirmation("not confirmed"), { family: "tenk_revenue" }).recommendation?.confirmation.status).toBe("not confirmed");
  });

  it("refuses bad limits and a missing family", () => {
    expect(() => recommend(pub, {})).toThrow(/family is required/);
    expect(() => recommend(pub, { family: "tenk_revenue", min_accuracy: 2 })).toThrow(/from 0 to 1/);
    expect(() => recommend(pub, { family: "tenk_revenue", max_price_usd: "0.0000001" })).toThrow(/at most 6 decimals/);
  });
});

describe("money", () => {
  it("compares prices exactly in atomic units", () => {
    expect(usdAtomic("0.001")).toBe(1000n);
    expect(usdAtomic("12.345678")).toBe(12_345_678n);
    expect(priceOf({ price_usd: { listed: "0.5", quoted: ["0.010000", "0.020000"], paid: [] } } as never)).toBe("0.020000");
    expect(priceOf({ price_usd: { listed: "0.5", quoted: [], paid: [] } } as never)).toBe("0.5");
  });
});

describe("an empty publication", () => {
  it("says no run is published yet", () => {
    const empty = loadPublication("/nonexistent");
    expect(empty.runs.size).toBe(0);
    expect(() => tasks(empty)).toThrow(/no run has been published yet/);
  });
});
