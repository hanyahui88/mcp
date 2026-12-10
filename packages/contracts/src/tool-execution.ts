import { z } from "zod";

/** 禁止由模型或普通调用方伪造的身份、授权、连接和凭证字段。 */
export const RESERVED_TOOL_ARGUMENT_KEYS = [
  "tenantId", "userId", "clientId", "authorizationId", "credentialId",
  "providerCredentialId", "connectionId", "baseUrl", "Authorization", "Cookie"
] as const;

export const ToolExecutionCommandSchema = z.object({
  toolName: z.string().trim().min(1).max(160),
  arguments: z.record(z.string(), z.unknown()).superRefine((value, context) => {
    for (const key of RESERVED_TOOL_ARGUMENT_KEYS) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: `参数 ${key} 由平台服务端管理，调用方不得提交`
        });
      }
    }
  }),
  idempotencyKey: z.string().trim().min(1).max(200).optional()
}).strict();

export const ToolExecutionResultSchema = z.object({
  output: z.unknown(),
  isError: z.boolean().optional()
}).strict();

export type ToolExecutionCommandContract = z.infer<typeof ToolExecutionCommandSchema>;
export type ToolExecutionResultContract = z.infer<typeof ToolExecutionResultSchema>;
