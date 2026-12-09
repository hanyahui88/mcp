/**
 * MCP Runtime 连接工厂。
 *
 * 负责使用官方 MCP Client 与 Streamable HTTP Transport 建立连接，
 * 可选 Bearer Token 只用于 MCP Server 的访问认证，不会传给模型 Provider。
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export interface McpConnection {
  client: Client;
  close(): Promise<void>;
}

/**
 * 连接一个 MCP Streamable HTTP 服务。
 * @param endpoint MCP 完整地址，例如 http://127.0.0.1:8081/mcp。
 * @param bearerToken 可选的 MCP 服务访问令牌。
 */
export async function connectMcp(endpoint: string, bearerToken?: string): Promise<McpConnection> {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
    throw new Error("远程 MCP 地址必须使用 HTTPS。");
  }
  const headers = bearerToken ? { Authorization: `Bearer ${bearerToken}` } : undefined;
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: headers ? { headers } : undefined
  });
  const client = new Client({ name: "trademark-skill-runtime", version: "1.0.0" });
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  return { client, close: () => client.close() };
}
