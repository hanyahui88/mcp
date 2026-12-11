import { z } from "zod";

/** 禁止由模型或普通调用方伪造的身份、授权、连接、路由和凭证字段。 */
export const RESERVED_TOOL_ARGUMENT_KEYS = [
  "tenantid", "tenant_id", "userid", "user_id", "clientid", "client_id",
  "authorizationid", "authorization_id", "credentialid", "credential_id",
  "providercredentialid", "connectionid", "connection_id", "toolid", "tool_id",
  "versionid", "version_id", "baseurl", "base_url", "authorization", "cookie", "token", "password", "apikey", "api_key",
  "headers", "method", "url", "path", "secret", "access_token", "refresh_token"
] as const;

function rejectReservedKeys(value: unknown, path: Array<string | number>, context: z.RefinementCtx): void {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      rejectReservedKeys(value[index], [...path, index], context);
    }
    return;
  }
  if (value === null || typeof value !== "object") return;

  for (const [key, child] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[-_]/g, "");
    const reserved = (RESERVED_TOOL_ARGUMENT_KEYS as readonly string[])
      .some((item) => item.replace(/[-_]/g, "") === normalized);
    if (reserved) {
      context.addIssue({
        code: "custom",
        path: [...path, key],
        message: `参数 ${key} 由平台服务端管理，调用方不得提交`
      });
      continue;
    }
    rejectReservedKeys(child, [...path, key], context);
  }
}

const safeToolArgumentsSchema = z.record(z.string(), z.unknown()).superRefine((value, context) => {
  rejectReservedKeys(value, [], context);
});

export const ToolExecutionCommandSchema = z.object({
  toolName: z.string().trim().min(1).max(160),
  arguments: safeToolArgumentsSchema,
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
  confirmationToken: z.string().trim().min(32).max(4096).optional()
}).strict();

/** 仅申请待确认挑战；不接受任何可伪造的用户确认布尔值或 Token。 */
export const ToolConfirmationRequestSchema = z.object({
  toolName: z.string().trim().min(1).max(160),
  arguments: safeToolArgumentsSchema
}).strict();

export const ToolExecutionResultSchema = z.object({
  output: z.unknown(),
  isError: z.boolean().optional()
}).strict();

export type ToolExecutionCommandContract = z.infer<typeof ToolExecutionCommandSchema>;
export type ToolExecutionResultContract = z.infer<typeof ToolExecutionResultSchema>;
export type ToolConfirmationRequestContract = z.infer<typeof ToolConfirmationRequestSchema>;
