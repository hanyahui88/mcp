import { acceptedContent, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { getMcpTenantContext } from "./auth/tenant-context.js";
import type { McpToolAction } from "./auth/internal-tool-gateway.js";

type ToolActionClient = (context: NonNullable<ReturnType<typeof getMcpTenantContext>>, action: McpToolAction) => Promise<unknown>;

function result(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }]
  };
}

/** 注册 SaaS 工具入口；TenantContext 只从 OAuth middleware 建立的 AsyncLocalStorage 读取。 */
export function registerSaasMcpTools(server: McpServer, callWeb: ToolActionClient): void {
  server.registerTool("saas_tool_execute", {
    title: "执行 SaaS 已发布工具",
    description: [
      "执行当前租户已发布的 SaaS 工具。",
      "toolName 使用 namespace.externalName 格式；arguments 只包含工具业务参数。",
      "高风险工具必须先请求确认并取得用户批准的 confirmationToken，再传入本工具。",
      "租户、用户、连接、URL、HTTP 方法及凭证由平台服务端决定，调用方不得传入。"
    ].join(" "),
    inputSchema: z.strictObject({
      toolName: z.string().trim().min(1).max(160),
      arguments: z.record(z.string(), z.unknown()),
      idempotencyKey: z.string().trim().min(1).max(200).optional(),
      confirmationToken: z.string().trim().min(32).max(4096).optional()
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }, async ({ toolName, arguments: args, idempotencyKey, confirmationToken }) => {
    const context = getMcpTenantContext();
    if (!context) return result({ error: "MCP_TENANT_CONTEXT_REQUIRED" });
    const command = {
      toolName,
      arguments: args,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(confirmationToken ? { confirmationToken } : {})
    };
    try { return result(await callWeb(context, { action: "execute", command })); }
    catch (error) { return result({ error: error instanceof Error ? error.message : "MCP_TOOL_EXECUTION_FAILED" }); }
  });

  server.registerTool("saas_tool_request_confirmation", {
    title: "申请高风险工具确认",
    description: "为指定高风险工具和参数创建待确认挑战。此步骤不会执行工具，也不会签发确认 Token。",
    inputSchema: z.strictObject({
      toolName: z.string().trim().min(1).max(160),
      arguments: z.record(z.string(), z.unknown())
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, async ({ toolName, arguments: args }) => {
    const context = getMcpTenantContext();
    if (!context) return result({ error: "MCP_TENANT_CONTEXT_REQUIRED" });
    try {
      return result(await callWeb(context, { action: "request_confirmation", command: { toolName, arguments: args } }));
    } catch (error) {
      return result({ error: error instanceof Error ? error.message : "TOOL_CONFIRMATION_FAILED" });
    }
  });

  server.registerTool("saas_tool_approve_confirmation", {
    title: "批准高风险工具执行",
    description: "只有用户在 MCP 客户端明确批准待确认挑战后才调用。返回一次性 confirmationToken；必须原样传给 saas_tool_execute。",
    inputSchema: z.strictObject({ challengeId: z.string().uuid() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, async ({ challengeId }, ctx) => {
    const context = getMcpTenantContext();
    if (!context) return result({ error: "MCP_TENANT_CONTEXT_REQUIRED" });

    // 不能因为模型调用了 approve Tool 就视为用户同意；必须由 MCP Client 展示 Elicitation 并收到明确 true。
    const response = inputResponse(ctx.mcpReq.inputResponses, "approveSaasTool");
    if (response.kind === "elicit" && response.action !== "accept") {
      return result({ error: "TOOL_CONFIRMATION_CANCELLED" });
    }
    const accepted = acceptedContent(ctx.mcpReq.inputResponses, "approveSaasTool", z.object({
      confirm: z.boolean()
    }));
    if (accepted?.confirm !== true) {
      if (response.kind === "elicit" && response.action === "accept") {
        return result({ error: "TOOL_CONFIRMATION_NOT_APPROVED" });
      }
      return inputRequired({
        inputRequests: {
          approveSaasTool: inputRequired.elicit({
            message: "请核对此前展示的工具名称、参数和确认挑战 " + challengeId + "。只有你本人明确同意后，才会签发一次性执行 Token。",
            requestedSchema: {
              type: "object",
              properties: {
                confirm: {
                  type: "boolean",
                  title: "我已核对工具和参数，并明确批准执行",
                  default: false
                }
              },
              required: ["confirm"]
            }
          })
        }
      });
    }

    try {
      return result(await callWeb(context, { action: "approve_confirmation", challengeId }));
    } catch (error) {
      return result({ error: error instanceof Error ? error.message : "TOOL_CONFIRMATION_FAILED" });
    }
  });
}
