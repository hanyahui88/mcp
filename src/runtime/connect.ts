/**
 * MCP Runtime 连接工厂。
 *
 * 使用官方 MCP Client 与 Streamable HTTP Transport 建立连接，并处理服务端 Elicitation。
 * 模型 API Key 与 MCP 访问 Token 分属不同连接，均不会传给模型上下文。
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export interface McpConnection {
  client: Client;
  close(): Promise<void>;
}
export type ElicitationHandler = (request: {
  params: {
    mode?: "form" | "url";
    message: string;
    url?: string;
    requestedSchema?: Record<string, unknown>;
  };
}) => Promise<
  | { action: "accept"; content?: Record<string, string | number | boolean | string[]> }
  | { action: "decline" }
  | { action: "cancel" }
>;

/**
 * 连接一个 MCP Streamable HTTP 服务。
 * @param endpoint MCP 完整地址，例如 http://127.0.0.1:8081/mcp。
 * @param bearerToken 可选的 MCP 服务访问令牌。
 * @param elicitationHandler 用户确认/输入处理器；未提供时默认取消，绝不自动批准。
 */
export async function connectMcp(
  endpoint: string,
  bearerToken?: string,
  elicitationHandler?: ElicitationHandler
): Promise<McpConnection> {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
    throw new Error("远程 MCP 地址必须使用 HTTPS。");
  }
  const headers = bearerToken ? { Authorization: `Bearer ${bearerToken}` } : undefined;
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: headers ? { headers } : undefined
  });
  const client = new Client(
    { name: "trademark-skill-runtime", version: "1.0.0" },
    { capabilities: { elicitation: { form: {}, url: {} } } }
  );

  // Elicitation 是服务端操作确认的最后一道用户交互边界。
  // 无 UI 时明确返回 cancel，避免 Runtime 在无人知情时执行导入等副作用。
  client.setRequestHandler("elicitation/create", async (request) => {
    if (!elicitationHandler) return { action: "cancel" };
    return elicitationHandler(request);
  });

  try {
    await client.connect(transport);
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  return { client, close: () => client.close() };
}
