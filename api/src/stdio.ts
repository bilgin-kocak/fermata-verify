/**
 * The MCP server over stdio, for Claude Code, Claude Desktop or any MCP client.
 *
 *   claude mcp add fermata-verify -- node /path/to/fermata-verify/api/src/stdio.ts
 *
 * FERMATA_DATA picks the publication root (default: data/published). Nothing goes to stdout but
 * the protocol.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createMcpServer } from "./mcp.ts";
import { DEFAULT_ROOT, loadPublication } from "./publication.ts";

const root = process.env.FERMATA_DATA ? new URL(process.env.FERMATA_DATA, `file://${process.cwd()}/`).pathname : DEFAULT_ROOT;
const server = createMcpServer(loadPublication(root));
await server.connect(new StdioServerTransport());
console.error(`fermata-verify MCP server on stdio over ${root}`);
