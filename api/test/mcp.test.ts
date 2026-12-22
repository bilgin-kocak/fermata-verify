import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.ts";
import { createMcpServer } from "../src/mcp.ts";
import { loadPublication, SAMPLE_ROOT } from "../src/publication.ts";

const pub = loadPublication(SAMPLE_ROOT);

async function inMemory(): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(pub).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return client;
}

type Structured = Record<string, unknown> & { recommendation?: { service: { id: string; resource_url: string }; payment: { max_amount_usd: string } } };

describe("the MCP server", () => {
  it("offers the three read-only tools", async () => {
    const client = await inMemory();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["get_scores", "list_tasks", "recommend_service"]);
    for (const tool of tools) expect(tool.annotations?.readOnlyHint).toBe(true);
    await client.close();
  });

  it("answers with the same queries as the HTTP API", async () => {
    const client = await inMemory();
    const result = await client.callTool({ name: "recommend_service", arguments: { family: "tenk_revenue", max_price_usd: "0.01" } });
    const value = result.structuredContent as Structured;
    expect(value.recommendation?.service.id).toBe("mock-data");
    expect(value.recommendation?.payment.max_amount_usd).toBe("0.001000");
    const http = await (await createApp(pub).request("/v1/recommend?family=tenk_revenue&max_price_usd=0.01")).json();
    expect(value).toEqual(http);
    const tasks = await client.callTool({ name: "list_tasks", arguments: {} });
    expect(JSON.parse((tasks.content as { text: string }[])[0]?.text ?? "{}").tasks).toHaveLength(5);
    await client.close();
  });

  it("reports a bad query as a tool error, not a crash", async () => {
    const client = await inMemory();
    const result = await client.callTool({ name: "get_scores", arguments: { family: "nope" } });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]?.text).toMatch(/no family/);
    await client.close();
  });

  it("works over streamable HTTP at /mcp", async () => {
    const app = createApp(pub);
    const transport = new StreamableHTTPClientTransport(new URL("http://fermata.test/mcp"), {
      fetch: (url, init) => Promise.resolve(app.fetch(new Request(url, init))),
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    const result = await client.callTool({ name: "get_scores", arguments: { family: "fed_funds" } });
    expect((result.structuredContent as { scores: unknown[] }).scores).toHaveLength(5);
    await client.close();
  });

  it("works over stdio", { timeout: 30_000 }, async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [new URL("../src/stdio.ts", import.meta.url).pathname],
      env: { PATH: process.env.PATH ?? "", FERMATA_DATA: SAMPLE_ROOT },
      stderr: "ignore",
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    const result = await client.callTool({ name: "list_tasks", arguments: {} });
    expect((result.structuredContent as { run: { run_id: string } }).run.run_id).toBe("testnet-m4-2");
    await client.close();
  });
});
