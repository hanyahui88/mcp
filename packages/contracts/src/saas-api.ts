import { z } from "zod";

/** 统一错误响应；不包含 SQL、堆栈、凭证或上游正文。 */
export const ApiErrorResponseSchema = z.object({
  code: z.string().min(1).max(120),
  message: z.string().min(1).max(500),
  requestId: z.string().min(1).max(160)
}).strict();

export const PaginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(512).optional()
}).strict();

const UUID = z.string().uuid();
const ISO_DATE = z.string().datetime({ offset: true });

/** 任务创建请求；租户与创建人由服务端上下文决定。 */
export const TaskCreateRequestSchema = z.object({
  toolId: UUID,
  toolVersionId: UUID,
  connectionId: UUID.nullable().optional(),
  input: z.record(z.string(), z.unknown()),
  idempotencyKey: z.string().trim().min(1).max(200),
  scheduledAt: ISO_DATE.optional(),
  expiresAt: ISO_DATE.optional()
}).strict();

export const TaskSchema = z.object({
  id: UUID,
  tenantId: UUID,
  createdBy: UUID,
  connectionId: UUID.nullable(),
  toolId: UUID,
  toolVersionId: UUID,
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled", "expired"]),
  priority: z.number().int(),
  input: z.record(z.string(), z.unknown()),
  output: z.unknown().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  scheduledAt: ISO_DATE,
  startedAt: ISO_DATE.nullable(),
  completedAt: ISO_DATE.nullable(),
  expiresAt: ISO_DATE.nullable(),
  createdAt: ISO_DATE,
  updatedAt: ISO_DATE
}).strict();

/** Provider 配置创建请求；不接受 tenantId、密钥或未知字段。 */
export const ProviderConfigCreateRequestSchema = z.object({
  provider: z.enum(["qwen", "deepseek", "claude", "openai-compatible"]),
  displayName: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(160),
  baseUrl: z.url().nullable().optional(),
  enabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  personalFallbackPolicy: z.enum(["disabled", "tenant_shared_if_personal_absent"]).optional(),
  timeoutMs: z.number().int().min(1000).max(300000).optional(),
  maxOutputTokens: z.number().int().positive().nullable().optional()
}).strict();

export const SkillCreateRequestSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,159}$/),
  description: z.string().max(2000),
  content: z.string().min(1).max(256 * 1024)
}).strict();

export const ConnectionCreateRequestSchema = z.object({
  name: z.string().trim().min(1).max(160),
  systemType: z.enum(["rest", "openapi", "adapter"]),
  environment: z.enum(["production", "staging", "development"]),
  baseUrl: z.url().max(2048),
  authType: z.enum(["none", "bearer", "api_key", "basic", "oauth2", "custom"]),
  fallbackPolicy: z.enum(["user_only", "user_then_tenant_shared"]).optional(),
  timeoutMs: z.number().int().min(250).max(60000).optional()
}).strict();

/** OpenAPI 导入候选选择；只允许本次导入产出的 operationId。 */
export const OpenApiImportSelectionSchema = z.object({
  operationIds: z.array(z.string().min(1).max(200)).max(500)
}).strict();

/** 受控工具测试；只接受业务参数，连接与凭证由服务端解析。 */
export const ToolTestRequestSchema = z.object({
  arguments: z.record(z.string(), z.unknown())
}).strict();

/** 业务连接凭证提交；明文只在请求中存在，服务端验证后立即加密。 */
export const ConnectionCredentialCreateRequestSchema = z.object({
  scope: z.enum(["personal", "tenant_shared"]),
  secret: z.string().min(1).max(65536),
  expiresAt: ISO_DATE.optional()
}).strict();

/** 凭证替换只更换密文与到期时间，不允许改变 scope 或归属。 */
export const ConnectionCredentialReplaceRequestSchema = z.object({
  secret: z.string().min(1).max(65536),
  expiresAt: ISO_DATE.optional()
}).strict();

export type ConnectionCredentialCreateRequestContract = z.infer<typeof ConnectionCredentialCreateRequestSchema>;
export type ConnectionCredentialReplaceRequestContract = z.infer<typeof ConnectionCredentialReplaceRequestSchema>;

/** 内部 MCP Tool 调用契约；不接收 Base URL、Authorization 或凭证字段。 */
export const InternalToolCallRequestSchema = z.object({
  requestId: z.string().min(1).max(160),
  authorizationId: z.string().max(256).optional(),
  toolName: z.string().trim().min(1).max(261),
  arguments: z.record(z.string(), z.unknown()),
  deadline: ISO_DATE.optional(),
  confirmationId: z.string().trim().min(1).max(200).optional()
}).strict();

/** 内部 MCP 高风险工具确认申请；必须与执行请求使用相同的工具名和业务参数。 */
export const InternalToolConfirmationRequestSchema = z.object({
  requestId: z.string().min(1).max(160),
  authorizationId: z.string().max(256).optional(),
  toolName: z.string().trim().min(1).max(261),
  arguments: z.record(z.string(), z.unknown())
}).strict();

export const InternalToolCallResponseSchema = z.object({
  requestId: z.string().min(1).max(160),
  status: z.enum(["succeeded", "failed"]),
  content: z.array(z.object({ type: z.literal("text"), text: z.string() }))
}).strict();

export type ApiErrorResponseContract = z.infer<typeof ApiErrorResponseSchema>;
export type TaskCreateRequestContract = z.infer<typeof TaskCreateRequestSchema>;
export type TaskContract = z.infer<typeof TaskSchema>;
export type ProviderConfigCreateRequestContract = z.infer<typeof ProviderConfigCreateRequestSchema>;
export type SkillCreateRequestContract = z.infer<typeof SkillCreateRequestSchema>;
export type ConnectionCreateRequestContract = z.infer<typeof ConnectionCreateRequestSchema>;
export type InternalToolCallRequestContract = z.infer<typeof InternalToolCallRequestSchema>;
export type InternalToolConfirmationRequestContract = z.infer<typeof InternalToolConfirmationRequestSchema>;
export type InternalToolCallResponseContract = z.infer<typeof InternalToolCallResponseSchema>;
/** Provider BYOK 凭证提交；明文只在请求中存在，服务端立即加密。 */
export const ProviderCredentialCreateRequestSchema = z.object({
  scope: z.enum(["personal", "tenant_shared"]),
  secret: z.string().min(1).max(65536),
  expiresAt: ISO_DATE.optional()
}).strict();

export type ProviderCredentialCreateRequestContract = z.infer<typeof ProviderCredentialCreateRequestSchema>;
