import { z } from "zod";

/** 禁止由模型或普通调用方伪造的身份、授权、连接和凭证字段。 */
export const RESERVED_TOOL_ARGUMENT_KEYS = [
  "tenantid", "userid", "clientid", "authorizationid", "credentialid",
  "providercredentialid", "connectionid", "baseurl", "authorization", "cookie"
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
    if ((RESERVED_TOOL_ARGUMENT_KEYS as readonly string[]).includes(key.toLowerCase())) {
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

export const ToolExecutionCommandSchema = z.object({
  toolName: z.string().trim().min(1).max(261),
  arguments: z.record(z.string(), z.unknown()).superRefine((value, context) => {
    rejectReservedKeys(value, [], context);
  }),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
  /** 服务端确认记录引用；是否有效由 ToolExecutionService 的 ConfirmationVerifier 判定。 */
  confirmationId: z.string().trim().min(1).max(200).optional()
}).strict();

export const ToolExecutionResultSchema = z.object({
  output: z.unknown(),
  isError: z.boolean().optional()
}).strict();

export type ToolExecutionCommandContract = z.infer<typeof ToolExecutionCommandSchema>;
export type ToolExecutionResultContract = z.infer<typeof ToolExecutionResultSchema>;
