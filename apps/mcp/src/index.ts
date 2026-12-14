// MCP server over stdio. Configure with TODO_SERVER_URL and TODO_TOKEN (see README > Claude).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.ts";
import { TodoClient } from "./todoClient.ts";

const baseUrl = process.env.TODO_SERVER_URL;
const token = process.env.TODO_TOKEN;
if (!baseUrl || !token) {
  console.error("Set TODO_SERVER_URL and TODO_TOKEN. Get a token with: pnpm --filter @todo/mcp login");
  process.exit(1);
}

await createServer(new TodoClient({ baseUrl, token })).connect(new StdioServerTransport());
