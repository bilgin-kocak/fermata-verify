/**
 * Serve the API and the MCP endpoint over HTTP.
 *
 *   FERMATA_DATA   publication root (default: data/published; data/sample for the sample)
 *   FERMATA_SITE   a site built by `pnpm --dir site build` (default: site/dist, if it exists)
 *   PORT           default 8787
 */

import { existsSync } from "node:fs";

import { serve } from "@hono/node-server";

import { createApp } from "./app.ts";
import { DEFAULT_ROOT, loadPublication } from "./publication.ts";

const fromCwd = (path: string): string => new URL(path, `file://${process.cwd()}/`).pathname.replace(/\/$/, "");
const root = process.env.FERMATA_DATA ? fromCwd(process.env.FERMATA_DATA) : DEFAULT_ROOT;
const defaultSite = new URL("../../site/dist", import.meta.url).pathname;
const site = process.env.FERMATA_SITE ? fromCwd(process.env.FERMATA_SITE) : existsSync(defaultSite) ? defaultSite : undefined;
const pub = loadPublication(root);
const port = Number(process.env.PORT ?? 8787);
serve({ fetch: createApp(pub, { site }).fetch, port }, (info) => {
  console.log(`Fermata Verify on http://localhost:${info.port} over ${root} (${pub.runs.size} runs${pub.sample ? ", sample" : ""})${site ? `, site ${site}` : ", no site"}`);
});
