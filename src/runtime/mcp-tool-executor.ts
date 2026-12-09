/**
 * MCP Client 工具执行器。
 *
 * 只通过官方 Client.listTools/callTool 调用远端 MCP Server；
 * 不直连业务仓库，不读取 Qdstoken，也不绕过服务端的 Elicitation 确认流程。
 */
import type { Client } from "@modelcontextprotocol/client";
import type { ToolExecutor } from "./types.js";

/** 将 MCP CallToolResult 中的文本内容安全归一化为 Agent 可读字符串。 */
export class McpToolExecutor implements ToolExecutor {
  constructor(private readonly client: Client) {}

  /**
   * 执行指定 MCP Tool。
   *
   * 若工具要求 Elicitation 而客户端未配置交互处理器，SDK 会拒绝/挂起调用；
   * 这里不自动接受确认，防止导入等有副作用操作被静默批准。
   */
  async execute(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const result = await this.client.callTool({ name, arguments: args }, undefined, { signal });
    const normalized = result as {
      isError?: boolean;
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = (normalized.content ?? [])
      .filter((item) => item.type === "text" && typeof item.text === "string")
      .map((item) => item.text)
      .join("\n");
    if (normalized.isError) throw new Error(text || `MCP 工具 ${name} 执行失败。`);
    return text || "MCP 工具已返回，但没有文本内容。";
  }
}
