import { z } from "zod";

/** TenantContext 的跨进程/HTTP DTO；expiresAt 使用 ISO 8601 字符串。 */
export const TenantContextContractSchema = z.object({
  tenantId: z.string().uuid(),
  userId: z.string().uuid(),
  issuer: z.string().url().max(2048),
  platformSubject: z.string().trim().min(1).max(512),
  clientId: z.string().trim().min(1).max(256).optional(),
  authorizationId: z.string().trim().min(1).max(256).optional(),
  scopes: z.array(z.string().trim().min(1).max(256)).max(100),
  requestId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
  expiresAt: z.string().refine((value) => Number.isFinite(Date.parse(value)), "必须是有效的 ISO 8601 时间")
}).strict();

export type TenantContextContract = z.infer<typeof TenantContextContractSchema>;
