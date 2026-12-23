import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { payArgs, plainUsd, requestUrl, shellLine } from "../pay-recommended.mjs";

const REPO = new URL("../../../", import.meta.url).pathname;
const SCRIPT = new URL("../pay-recommended.mjs", import.meta.url).pathname;
const FAKE = new URL("./fake-circle.mjs", import.meta.url).pathname;
const WALLET = "0x1111111111111111111111111111111111111111";

let api: string;
let server: ChildProcess;

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

beforeAll(async () => {
  const port = await freePort();
  api = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(REPO, "api/src/server.ts")], {
    env: { ...process.env, FERMATA_DATA: join(REPO, "data/sample"), PORT: String(port) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${api}/v1`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the API did not start");
}, 30_000);

afterAll(() => {
  server.kill();
});

/** Run the script against the sample API with the fake Circle CLI; return its output and CLI calls. */
function run(args: string[], env: Record<string, string> = {}) {
  const log = join(mkdtempSync(join(tmpdir(), "fake-circle-")), "calls.jsonl");
  const r = spawnSync(process.execPath, [SCRIPT, "--api", api, "--circle", FAKE, ...args], {
    env: { ...process.env, FAKE_CIRCLE_LOG: log, ...env },
    encoding: "utf8",
  });
  const calls: string[][] = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { status: r.status, out: r.stdout, err: r.stderr, calls };
}

const BODY = '{"series":"FEDFUNDS","date":"2023-06-01"}';

describe("pay-recommended against the sample", () => {
  it("estimates but does not pay without --pay, capped at the published price", () => {
    const r = run(["--family", "fed_funds", "--max-price", "0.01", "--address", WALLET, "-d", BODY]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("NOTE: Sample data");
    expect(r.out).toContain("Recommended for fed_funds: Mock answer seller on TLS 1.3 only (mock-answer-tls13)");
    expect(r.out).toContain("scored 2026-12-22");
    expect(r.out).toContain("Not paid.");
    expect(r.calls).toEqual([
      ["services", "pay", "https://localhost:4444/answer", "--address", WALLET, "--chain", "ARC-TESTNET", "-X", "POST", "-d", BODY, "--max-amount", "0.001", "--estimate", "--output", "json"],
    ]);
  }, 30_000);

  it("pays once with --pay, after the estimate", () => {
    const r = run(["--family", "fed_funds", "--address", WALLET, "-d", BODY, "--pay"]);
    expect(r.status, r.err).toBe(0);
    expect(r.calls).toHaveLength(2);
    expect(r.calls[0]).toContain("--estimate");
    expect(r.calls[1]).not.toContain("--estimate");
    expect(r.calls[1]).toEqual(expect.arrayContaining(["--max-amount", "0.001", "-d", BODY]));
    expect(r.out).toContain("ANSWER: 4.21");
  }, 30_000);

  it("does not send a failed paid request again", () => {
    const r = run(["--family", "fed_funds", "--address", WALLET, "-d", BODY, "--pay"], { FAKE_CIRCLE_FAIL: "pay" });
    expect(r.status).toBe(1);
    expect(r.err).toContain("it was not sent again");
    expect(r.calls.filter((c) => !c.includes("--estimate"))).toHaveLength(1);
  }, 30_000);

  it("pays nothing when the estimate fails", () => {
    const r = run(["--family", "fed_funds", "--address", WALLET, "-d", BODY, "--pay"], { FAKE_CIRCLE_FAIL: "estimate" });
    expect(r.status).toBe(1);
    expect(r.err).toContain("nothing was paid");
    expect(r.calls).toHaveLength(1);
  }, 30_000);

  it("shows the input schema and stops when no request is given", () => {
    const r = run(["--family", "treasury_10y", "--address", WALLET, "--pay"]);
    expect(r.status).toBe(3);
    expect(r.calls).toEqual([["services", "inspect", "https://localhost:4444/answer", "-X", "POST", "--output", "json"]]);
  }, 30_000);

  it("says the Circle CLI is not installed, after the recommendation, and pays nothing", () => {
    const log = join(mkdtempSync(join(tmpdir(), "no-circle-")), "calls.jsonl");
    const r = spawnSync(process.execPath, [SCRIPT, "--api", api, "--circle", join(tmpdir(), "no-such-circle-cli"), "--family", "fed_funds", "--address", WALLET], {
      env: { ...process.env, FAKE_CIRCLE_LOG: log },
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(4);
    expect(r.stdout).toContain("Recommended for fed_funds:");
    expect(r.stdout).toContain("is not installed, so this stops here and nothing was paid");
    expect(r.stderr).not.toContain("error:");
    expect(existsSync(log)).toBe(false);
  }, 30_000);

  it("refuses a wallet on another network than the scores", () => {
    const r = run(["--family", "fed_funds", "--address", WALLET, "--chain", "ARC", "-d", BODY, "--pay"]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("scored and is paid on eip155:5042002 (ARC-TESTNET), not ARC");
    expect(r.calls).toEqual([]);
  }, 30_000);

  it("pays nothing when no service meets the limits, and says why", () => {
    const r = run(["--family", "fed_funds", "--max-price", "0.0005", "--address", WALLET, "-d", BODY, "--pay"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("No service in fed_funds meets your limits");
    expect(r.out).toContain("price above");
    expect(r.calls).toEqual([]);
  }, 30_000);

  it("passes the API's refusal on, and checks its own arguments", () => {
    expect(run(["--family", "nope", "--address", WALLET]).err).toContain("answered 404");
    expect(run(["--family", "fed_funds"]).err).toContain("--family and --address are required");
    expect(run(["--family", "fed_funds", "--address", WALLET, "-d", "{not json"]).err).toContain("--data is not JSON");
    const down = spawnSync(process.execPath, [SCRIPT, "--api", "http://127.0.0.1:9", "--family", "fed_funds", "--address", WALLET], { encoding: "utf8" });
    expect(down.status).toBe(2);
    expect(down.stderr).toContain("could not ask http://127.0.0.1:9");
  }, 30_000);
});

describe("the pay command", () => {
  const rec = {
    service: { id: "s", resource_url: "https://seller.example/v1/rate?fmt=json", method: "GET" },
    payment: { max_amount_usd: "0.025000", rail: "vanilla" },
  };

  it("pays a vanilla-rail seller onchain with --direct, and appends query parameters", () => {
    const args = payArgs(rec, { address: WALLET, chain: "ARC", query: "series=DGS10&date=2025-06-02", estimate: false });
    expect(args).toEqual([
      "services", "pay", "https://seller.example/v1/rate?fmt=json&series=DGS10&date=2025-06-02", "--address", WALLET, "--chain", "ARC",
      "-X", "GET", "--max-amount", "0.025", "--direct", "--output", "json",
    ]);
  });

  it("writes amounts and command lines a shell takes as they are", () => {
    expect(plainUsd("0.001000")).toBe("0.001");
    expect(plainUsd("1.000000")).toBe("1");
    expect(requestUrl("https://a.example/x", undefined)).toBe("https://a.example/x");
    expect(shellLine("circle", ["services", "pay", "-d", `{"a":"it's"}`])).toBe(`circle services pay -d '{"a":"it'\\''s"}'`);
  });
});
