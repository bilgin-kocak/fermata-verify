/**
 * The MCP server: three read-only tools over the published results, the same queries as the HTTP
 * API (core.ts). Served over stdio (`stdio.ts`) and over streamable HTTP at `/mcp` (`app.ts`).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { QueryError, recommend, scores, tasks } from "./core.ts";
import type { Publication } from "./publication.ts";

export const SERVER_INFO = { name: "fermata-verify", version: "0.1.0" } as const;

const INSTRUCTIONS =
  "Fermata Verify scores data services that agents buy on Arc: it pays each one for hidden questions with known answers, " +
  "checks every reply with a deterministic checker, and publishes accuracy and cost per correct answer, with the Arc payment " +
  "and settlement transactions and an onchain anchor of the run. Call list_tasks to see the question families, get_scores for " +
  "a family's table, and recommend_service to get the service to pay, its resource URL and payment terms. Every score is a " +
  "snapshot of its run date. The seller's live 402 is what you sign: never pay more than max_amount_usd.";

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

function answer(fn: () => Record<string, unknown>): ToolResult {
  try {
    const value = fn();
    return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], structuredContent: value };
  } catch (error) {
    if (!(error instanceof QueryError)) throw error;
    const value = { error: error.message, ...(error.detail === undefined ? {} : { detail: error.detail }) };
    return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], isError: true };
  }
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export function createMcpServer(pub: Publication): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  server.registerTool(
    "list_tasks",
    {
      title: "List question families",
      description: "The question families of the current scoring run: unit, tolerance, where the answer key comes from, how many questions, which services were scored, and the pick.",
      annotations: READ_ONLY,
    },
    async () => answer(() => tasks(pub)),
  );
  server.registerTool(
    "get_scores",
    {
      title: "Get scores",
      description: "Every scored service in a family (or all families): accuracy with its 95% interval, cost per correct answer in USDC, latency, price, rank, run date, and the Arc settlement transactions.",
      inputSchema: {
        family: z.string().optional().describe("A family from list_tasks, e.g. tenk_revenue. Omit for every family."),
        split: z.enum(["A", "B"]).optional().describe("A: the scoring run (default). B: the confirmation run."),
      },
      annotations: READ_ONLY,
    },
    async ({ family, split }) => answer(() => scores(pub, { family, split })),
  );
  server.registerTool(
    "recommend_service",
    {
      title: "Recommend a service",
      description:
        "The service to pay for a family's questions: the first in the published ranking (the protocol's frozen rule) that meets your limits. " +
        "Returns its resource URL, method and x402 payment terms (network, asset, pay-to, price, max amount), its score, the split-B confirmation status, and links to the evidence.",
      inputSchema: {
        family: z.string().describe("A family from list_tasks, e.g. treasury_10y."),
        max_price_usd: z.string().regex(/^\d+(\.\d{1,6})?$/).optional().describe("The most you will pay per call, in USD, e.g. 0.05."),
        min_accuracy: z.number().min(0).max(1).optional().describe("The lowest accuracy you accept, 0 to 1. Default: the protocol's threshold."),
      },
      annotations: READ_ONLY,
    },
    async ({ family, max_price_usd, min_accuracy }) => answer(() => recommend(pub, { family, max_price_usd, min_accuracy })),
  );
  return server;
}
