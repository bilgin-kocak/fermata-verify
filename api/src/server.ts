/**
 * Serve the API and the MCP endpoint over HTTP.
 *
 *   FERMATA_DATA   publication root (default: data/published; data/sample for the sample)
 *   PORT           default 8787
 */

import { serve } from "@hono/node-server";

import { createApp } from "./app.ts";
import { DEFAULT_ROOT, loadPublication } from "./publication.ts";

const root = process.env.FERMATA_DATA ? new URL(process.env.FERMATA_DATA, `file://${process.cwd()}/`).pathname : DEFAULT_ROOT;
const pub = loadPublication(root);
const port = Number(process.env.PORT ?? 8787);
serve({ fetch: createApp(pub).fetch, port }, (info) => {
  console.log(`Fermata Verify API on http://localhost:${info.port} over ${root} (${pub.runs.size} runs${pub.sample ? ", sample" : ""})`);
});
