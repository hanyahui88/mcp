import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";
import { createMcpServer } from "../dist/mcp-server.js";

const skills = await loadSkills(new URL("../skills", import.meta.url).pathname);
const handler = createMcpHandler(() => createMcpServer(skills));
const app = express();
app.all("/mcp", toNodeHandler(handler));

const httpServer = app.listen(0, "127.0.0.1");
await once(httpServer, "listening");
const address = httpServer.address();
assert.ok(address && typeof address === "object");

const client = new Client({ name: "trademark-warehouse-smoke-test", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(
  new URL(`http://127.0.0.1:${address.port}/mcp`)
);

try {
  await client.connect(transport);

  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "ping"));
  assert.ok(tools.some((tool) => tool.name === "import_trademark_excel"));

  const ping = await client.callTool({ name: "ping", arguments: {} });
  assert.equal(ping.isError, undefined);
  assert.match(ping.content[0].text, /运行正常/);

  const { resources } = await client.listResources();
  assert.ok(resources.some((resource) => resource.uri === "trademark://import-guide"));

  const { prompts } = await client.listPrompts();
  assert.ok(prompts.some((prompt) => prompt.name === "trademark_excel_import"));
} finally {
  await client.close().catch(() => undefined);
  httpServer.closeAllConnections();
  await new Promise((resolve, reject) => {
    httpServer.close((error) => error ? reject(error) : resolve());
  });
}
