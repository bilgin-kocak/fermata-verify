import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.ts";
import { loadPublication, SAMPLE_ROOT } from "../src/publication.ts";

const app = createApp(loadPublication(SAMPLE_ROOT));
const get = async (path: string) => {
  const response = await app.request(path);
  return { status: response.status, headers: response.headers, body: (await response.json()) as Record<string, unknown> };
};

describe("the HTTP API", () => {
  it("answers each route as JSON, open to any origin", async () => {
    for (const path of ["/", "/v1/tasks", "/v1/scores?family=tenk_filing", "/v1/recommend?family=treasury_10y&max_price_usd=0.01", "/v1/runs", "/v1/runs/testnet-m4-2"]) {
      const response = await app.request(path, { headers: { origin: "https://example.org" } });
      expect(response.status, path).toBe(200);
      expect(response.headers.get("access-control-allow-origin"), path).toBe("*");
    }
  });

  it("turns query errors into 400 and 404 with the reason", async () => {
    expect(await get("/v1/scores?family=nope")).toMatchObject({ status: 404, body: { error: expect.stringMatching(/no family/) } });
    expect(await get("/v1/recommend")).toMatchObject({ status: 400 });
    expect(await get("/v1/recommend?family=tenk_revenue&min_accuracy=abc")).toMatchObject({ status: 400 });
    expect(await get("/v1/runs/nope")).toMatchObject({ status: 404 });
    expect(await get("/nope")).toMatchObject({ status: 404 });
  });

  it("serves the published files with the hashes the index lists", async () => {
    const run = (await get("/v1/runs/testnet-m4-2")).body as { files: { name: string; sha256: string; url: string }[] };
    expect(run.files.map((f) => f.name)).toContain("run.json");
    for (const file of run.files.filter((f) => ["run.json", "calls.jsonl", "charts/tenk_revenue.svg"].includes(f.name))) {
      const response = await app.request(file.url);
      expect(response.status).toBe(200);
      expect(createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex")).toBe(file.sha256);
    }
    expect((await app.request("/data/index.json")).headers.get("content-type")).toMatch(/application\/json/);
  });

  it("serves nothing outside the publication", async () => {
    for (const path of ["/data/../../package.json", "/data/%2e%2e/%2e%2e/package.json", "/data/testnet-m4-2", "/data/missing.json"]) {
      expect((await app.request(path)).status, path).toBe(404);
    }
  });
});
