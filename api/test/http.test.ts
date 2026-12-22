import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

describe("serving a built site", () => {
  const site = mkdtempSync(join(tmpdir(), "fermata-site-"));
  mkdirSync(join(site, "families"));
  writeFileSync(join(site, "index.html"), "<!doctype html><p>home</p>");
  writeFileSync(join(site, "families/fed_funds.html"), "<!doctype html><p>fed funds</p>");
  const withSite = createApp(loadPublication(SAMPLE_ROOT), { site });

  it("serves the site at / and its pages, and the API beside it", async () => {
    const home = await withSite.request("/");
    expect(home.headers.get("content-type")).toMatch(/text\/html/);
    expect(await home.text()).toContain("home");
    expect(await (await withSite.request("/families/fed_funds.html")).text()).toContain("fed funds");
    expect(((await (await withSite.request("/v1")).json()) as { endpoints: string[] }).endpoints).toContain("/v1/recommend?family=&max_price_usd=&min_accuracy=");
    expect((await withSite.request("/v1/tasks")).status).toBe(200);
  });

  it("serves nothing outside the site, and answers a missing page as JSON", async () => {
    for (const path of ["/../package.json", "/%2e%2e/package.json", "/families/nope.html"]) {
      const response = await withSite.request(path);
      expect(response.status, path).toBe(404);
      expect(response.headers.get("content-type"), path).toMatch(/application\/json/);
    }
  });

  it("serves the notary's public key from the publication", async () => {
    const response = await withSite.request("/data/notary.json");
    expect(response.status).toBe(200);
    expect(((await response.json()) as { notary_key: string }).notary_key).toMatch(/^0[23][0-9a-f]{64}$/);
  });
});
