/**
 * The HTTP API: read-only, free, no keys. Routes:
 *
 *   GET /                                          what is here
 *   GET /v1/tasks                                  the question families
 *   GET /v1/scores?family=&split=                  scores of a split (A by default)
 *   GET /v1/recommend?family=&max_price_usd=&min_accuracy=
 *   GET /v1/runs                                   every published run
 *   GET /v1/runs/:id                               one run, its anchor and its files
 *   GET /data/<path>                               the published files themselves
 *   POST /mcp                                      the MCP server, over streamable HTTP (stateless)
 *   GET /v1                                        what is here, as JSON
 *
 * With a built site (`createApp(pub, { site })`), every other GET path serves its file, and `/` its
 * index.html; without one, `/` answers as `/v1` does.
 */

import { readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { type Context, Hono } from "hono";
import { cors } from "hono/cors";

import { QueryError, recommend, run, runs, scores, tasks } from "./core.ts";
import { createMcpServer, SERVER_INFO } from "./mcp.ts";
import type { Publication } from "./publication.ts";

const TYPES: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/jsonl; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

export interface AppOptions {
  /** A folder built by site/src/build.ts, served for every GET path the API does not answer. */
  readonly site?: string | undefined;
}

/** The file under `base` a URL path names, or null if it names none or leaves `base`. */
function fileUnder(base: string, urlPath: string): string | null {
  let relative: string;
  try {
    relative = normalize(decodeURIComponent(urlPath));
  } catch {
    return null;
  }
  const path = join(base, relative);
  if (relative.startsWith("..") || relative.includes(`${sep}..`) || !path.startsWith(base + sep)) return null;
  try {
    return statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

const TEXT_TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

export function createApp(pub: Publication, options: AppOptions = {}): Hono {
  const app = new Hono();
  // Open to any origin: everything here is public and read-only, and nothing needs a credential.
  app.use("*", cors({
    origin: "*",
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: ["content-type", "accept", "mcp-protocol-version", "mcp-session-id", "last-event-id"],
    exposeHeaders: ["mcp-session-id"],
  }));

  const json = (c: Context, fn: () => unknown) => {
    try {
      c.header("cache-control", "public, max-age=300");
      return c.json(fn() as Record<string, unknown>);
    } catch (error) {
      if (!(error instanceof QueryError)) throw error;
      return c.json({ error: error.message, ...(error.detail === undefined ? {} : { detail: error.detail }) }, error.status);
    }
  };

  const about = (c: Context) =>
    c.json({
      name: "Fermata Verify",
      about: "Independent scores of data services that agents buy on Arc. Read-only and free.",
      ...(pub.sample ? { notice: "This deployment serves the sample publication: a testnet run against mock sellers." } : {}),
      endpoints: ["/v1/tasks", "/v1/scores?family=&split=", "/v1/recommend?family=&max_price_usd=&min_accuracy=", "/v1/runs", "/v1/runs/:id", "/data/index.json", "/mcp"],
      mcp: { ...SERVER_INFO, transport: "streamable HTTP at /mcp, or stdio: pnpm --dir api mcp" },
    });
  app.get("/v1", about);
  if (!options.site) app.get("/", about);
  app.get("/v1/tasks", (c) => json(c, () => tasks(pub)));
  app.get("/v1/scores", (c) => json(c, () => scores(pub, { family: c.req.query("family"), split: c.req.query("split") })));
  app.get("/v1/recommend", (c) =>
    json(c, () => recommend(pub, { family: c.req.query("family"), max_price_usd: c.req.query("max_price_usd"), min_accuracy: c.req.query("min_accuracy") })),
  );
  app.get("/v1/runs", (c) => json(c, () => runs(pub)));
  app.get("/v1/runs/:id", (c) => json(c, () => run(pub, c.req.param("id"))));

  app.get("/data/*", (c) => {
    const path = fileUnder(pub.root, c.req.path.slice("/data/".length));
    if (path === null) return c.json({ error: "not found" }, 404);
    c.header("content-type", TYPES[extname(path)] ?? "application/octet-stream");
    c.header("cache-control", "public, max-age=300");
    return c.body(readFileSync(path));
  });

  // Stateless: a server and a transport per request, so any instance can answer any request.
  app.all("/mcp", async (c) => {
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true }); // no sessionIdGenerator: stateless
    const server = createMcpServer(pub);
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      void server.close();
    }
  });

  const site = options.site;
  if (site) {
    app.get("*", (c) => {
      const wanted = c.req.path.endsWith("/") ? `${c.req.path}index.html` : c.req.path;
      const path = fileUnder(site, wanted.slice(1));
      if (path === null) return c.notFound();
      c.header("content-type", TEXT_TYPES[extname(path)] ?? TYPES[extname(path)] ?? "application/octet-stream");
      c.header("cache-control", "public, max-age=300");
      return c.body(readFileSync(path));
    });
  }

  app.notFound((c) => c.json({ error: "not found", see: "/v1" }, 404));
  return app;
}
