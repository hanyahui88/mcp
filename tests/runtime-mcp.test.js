import assert from "node:assert/strict";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { McpToolExecutor } from "../dist/runtime/mcp-tool-executor.js";

/** 使用官方内存传输验证 Runtime Executor 确实通过 MCP Client 调用服务端 Tool。 */
async function testMcpToolExecutorCallsRemoteTool() {
  const server = new McpServer({ name: "executor-test", version: "1.0.0" });
  server.registerTool("echo", {
    description: "返回传入内容",
    inputSchema: z.object({ value: z.string() })
  }, async ({ value }) => ({
    content: [{ type: "text", text: `echo:${value}` }]
  }));

  const client = new Client({ name: "executor-test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const executor = new McpToolExecutor(client);
    assert.equal(await executor.execute("echo", { value: "hello" }), "echo:hello");
    await assert.rejects(() => executor.execute("missing", {}));
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}
await testMcpToolExecutorCallsRemoteTool();
