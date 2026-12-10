import { z } from "zod";

const issuerSchema = z.string().url().max(2048).superRefine((value, context) => {
  const parsed = new URL(value);
  const loopbackHttp = parsed.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !loopbackHttp) {
    context.addIssue({ code: "custom", message: "Issuer 必须使用 HTTPS（本机 Mock 可使用 loopback HTTP）" });
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    context.addIssue({ code: "custom", message: "Issuer URL 不得包含用户信息或 Fragment" });
  }
});

/** TenantContext 的跨进程/HTTP DTO；expiresAt 使用 ISO 8601 字符串。 */
export const TenantContextContractSchema = z.object({
  tenantId: z.string().uuid(),
  userId: z.string().uuid(),
  issuer: issuerSchema,
  platformSubject: z.string().trim().min(1).max(512),
  clientId: z.string().trim().min(1).max(256).optional(),
  authorizationId: z.string().trim().min(1).max(256).optional(),
  scopes: z.array(z.string().trim().min(1).max(256)).max(100).superRefine((scopes, context) => {
    if (new Set(scopes).size !== scopes.length) {
      context.addIssue({ code: "custom", message: "Scope 不得重复" });
    }
  }),
  requestId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
  expiresAt: z.string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/)
    .refine((value) => Number.isFinite(Date.parse(value)), "必须是有效的 ISO 8601 时间")
}).strict();

export type TenantContextContract = z.infer<typeof TenantContextContractSchema>;
