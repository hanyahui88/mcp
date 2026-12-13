/**
 * API-01 契约生成器。
 *
 * 生成 packages/contracts/openapi/saas-v1.json。契约只描述已排期/已实现领域的
 * 机器可校验形状；新增接口必须先在此登记，再进入 Route Handler 开发。
 * 运行：node scripts/api01/generate-contract.mjs
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = resolve(root, "packages/contracts/openapi/saas-v1.json");

const str = (extra = {}) => ({ type: "string", ...extra });
const uuid = () => str({ format: "uuid" });
const date = () => str({ format: "date-time" });
const integer = (extra = {}) => ({ type: "integer", ...extra });
const bool = () => ({ type: "boolean" });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const arr = (items) => ({ type: "array", items });
const nullable = (schema) => ({ ...schema, nullable: true });
const obj = (properties, required = []) => ({
  type: "object", properties, required, additionalProperties: false
});

const schemas = {
  Error: obj({
    code: str({ maxLength: 120 }),
    message: str({ maxLength: 500 }),
    requestId: str({ maxLength: 160 })
  }, ["code", "message", "requestId"]),
  Health: obj({ status: str({ enum: ["ok", "degraded"] }) }, ["status"]),
  Session: obj({
    userId: uuid(), issuer: str(), subject: str(), displayName: str(),
    expiresAt: date()
  }, ["userId", "issuer", "subject", "displayName", "expiresAt"]),
  TenantContext: obj({
    tenantId: uuid(), tenantName: str(), role: str({ enum: ["owner", "admin", "member"] }),
    tenantStatus: str({ enum: ["active", "suspended", "deleted"] })
  }, ["tenantId", "tenantName", "role", "tenantStatus"]),
  Tenant: obj({
    id: uuid(), name: str({ maxLength: 160 }), slug: str({ maxLength: 80 }),
    status: str({ enum: ["active", "suspended", "deleted"] }),
    createdAt: date()
  }, ["id", "name", "slug", "status", "createdAt"]),
  TenantCreate: obj({
    name: str({ minLength: 1, maxLength: 160 }),
    slug: str({ pattern: "^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$" })
  }, ["name", "slug"]),
  Member: obj({
    memberId: uuid(), userId: uuid(), displayName: str(),
    role: str({ enum: ["owner", "admin", "member"] }),
    status: str({ enum: ["active", "invited", "suspended", "removed"] }),
    joinedAt: nullable(date()), createdAt: date()
  }, ["memberId", "userId", "displayName", "role", "status", "createdAt"]),
  MemberRoleUpdate: obj({ role: str({ enum: ["admin", "member"] }) }, ["role"]),
  Invitation: obj({
    id: uuid(), email: str({ format: "email" }), role: str({ enum: ["admin", "member"] }),
    status: str({ enum: ["pending", "accepted", "revoked", "expired"] }),
    expiresAt: date(), createdAt: date()
  }, ["id", "email", "role", "status", "expiresAt", "createdAt"]),
  InvitationSummary: obj({
    id: uuid(), email: str({ format: "email" }), role: str({ enum: ["admin", "member"] }),
    expiresAt: date(), acceptedAt: nullable(date()), revokedAt: nullable(date()), createdAt: date()
  }, ["id", "email", "role", "expiresAt", "createdAt"]),
  InvitationCreate: obj({
    email: str({ format: "email", maxLength: 320 }),
    role: str({ enum: ["admin", "member"] })
  }, ["email", "role"]),
  InvitationAccept: obj({ token: str({ minLength: 1, maxLength: 2048 }) }, ["token"]),
  Connection: obj({
    id: uuid(), name: str({ maxLength: 160 }),
    systemType: str({ enum: ["rest", "openapi", "adapter"] }),
    environment: str({ enum: ["production", "staging", "development"] }),
    baseUrl: str({ maxLength: 2048 }), authType: str({ maxLength: 32 }),
    fallbackPolicy: str({ enum: ["user_only", "user_then_tenant_shared"] }),
    timeoutMs: integer({ minimum: 100, maximum: 120000 }),
    configVersion: integer({ minimum: 1 }),
    status: str({ enum: ["active", "disabled", "unhealthy"] }),
    createdAt: date(), updatedAt: date()
  }, ["id", "name", "systemType", "environment", "baseUrl", "authType",
    "fallbackPolicy", "timeoutMs", "configVersion", "status", "createdAt", "updatedAt"]),
  ConnectionCreate: obj({
    name: str({ maxLength: 160 }),
    systemType: str({ enum: ["rest", "openapi", "adapter"] }),
    environment: str({ enum: ["production", "staging", "development"] }),
    baseUrl: str({ maxLength: 2048 }), authType: str({ maxLength: 32 }),
    fallbackPolicy: str({ enum: ["user_only", "user_then_tenant_shared"] }),
    timeoutMs: integer({ minimum: 250, maximum: 60000 })
  }, ["name", "systemType", "environment", "baseUrl", "authType"]),
  ConnectionUpdate: obj({
    name: str({ maxLength: 160 }),
    systemType: str({ enum: ["rest", "openapi", "adapter"] }),
    environment: str({ enum: ["production", "staging", "development"] }),
    baseUrl: str({ maxLength: 2048 }), authType: str({ maxLength: 32 }),
    fallbackPolicy: str({ enum: ["user_only", "user_then_tenant_shared"] }),
    timeoutMs: integer({ minimum: 250, maximum: 60000 }),
    configVersion: integer({ minimum: 1 })
  }, ["configVersion"]),
  ConnectionTestResult: obj({
    connectionId: uuid(), reachable: bool(), authenticationTested: bool(),
    outcome: str(), statusCode: nullable(integer()), durationMs: integer({ minimum: 0 })
  }, ["connectionId", "reachable", "authenticationTested", "outcome", "durationMs"]),
  ProviderCapabilities: obj({
    streaming: bool(), toolCalling: bool(), jsonSchemaTools: bool(),
    cancellation: bool(), tokenUsage: bool()
  }, ["streaming", "toolCalling", "jsonSchemaTools", "cancellation", "tokenUsage"]),
  ProviderConfig: obj({
    id: uuid(), provider: str({ enum: ["qwen", "deepseek", "claude", "openai-compatible"] }),
    displayName: str({ maxLength: 120 }), model: str({ maxLength: 160 }),
    baseUrl: nullable(str({ maxLength: 2048 })), enabled: bool(), isDefault: bool(),
    personalFallbackPolicy: str({ enum: ["disabled", "tenant_shared_if_personal_absent"] }),
    timeoutMs: integer({ minimum: 1000, maximum: 300000 }),
    maxOutputTokens: nullable(integer({ minimum: 1 })),
    capabilities: ref("ProviderCapabilities"), createdAt: date(), updatedAt: date()
  }, ["id", "provider", "displayName", "model", "enabled", "isDefault",
    "personalFallbackPolicy", "timeoutMs", "capabilities", "createdAt", "updatedAt"]),
  ProviderConfigCreate: obj({
    provider: str({ enum: ["qwen", "deepseek", "claude", "openai-compatible"] }),
    displayName: str({ maxLength: 120 }), model: str({ maxLength: 160 }),
    baseUrl: nullable(str({ maxLength: 2048 })), enabled: bool(), isDefault: bool(),
    personalFallbackPolicy: str({ enum: ["disabled", "tenant_shared_if_personal_absent"] }),
    timeoutMs: integer({ minimum: 1000, maximum: 300000 }),
    maxOutputTokens: nullable(integer({ minimum: 1 }))
  }, ["provider", "displayName", "model"]),
  ProviderConfigUpdate: obj({
    displayName: str({ maxLength: 120 }), model: str({ maxLength: 160 }),
    baseUrl: nullable(str({ maxLength: 2048 })), enabled: bool(), isDefault: bool(),
    personalFallbackPolicy: str({ enum: ["disabled", "tenant_shared_if_personal_absent"] }),
    timeoutMs: integer({ minimum: 1000, maximum: 300000 }),
    maxOutputTokens: nullable(integer({ minimum: 1 }))
  }),
  ProviderCredentialCreate: obj({
    scope: str({ enum: ["personal", "tenant_shared"] }),
    secret: str({ minLength: 1, maxLength: 65536 }),
    expiresAt: date()
  }, ["scope", "secret"]),
  ProviderCredentialSummary: obj({
    credentialId: uuid(), scope: str({ enum: ["personal", "tenant_shared"] }),
    status: str({ enum: ["pending_validation", "active", "invalid", "expired", "revoked"] }),
    ownerUserId: nullable(uuid()), expiresAt: nullable(date()), createdAt: date()
  }, ["credentialId", "scope", "status", "createdAt"]),
  ProviderCredentialValidation: obj({
    credentialId: uuid(), status: str({ enum: ["active", "invalid"] }),
    statusCode: nullable(integer())
  }, ["credentialId", "status"]),
  ProviderCredentialMutation: obj({
    credentialId: uuid(), status: str()
  }, ["credentialId", "status"]),
  ConnectionCredentialCreate: obj({
    scope: str({ enum: ["personal", "tenant_shared"] }),
    secret: str({ minLength: 1, maxLength: 65536 }),
    expiresAt: date()
  }, ["scope", "secret"]),
  ConnectionCredentialReplace: obj({
    secret: str({ minLength: 1, maxLength: 65536 }),
    expiresAt: date()
  }, ["secret"]),
  ConnectionCredentialSummary: obj({
    credentialId: uuid(), scope: str({ enum: ["personal", "tenant_shared"] }),
    status: str({ enum: ["pending_validation", "active", "invalid", "expired", "revoked"] }),
    ownerUserId: nullable(uuid()), expiresAt: nullable(date()),
    lastValidatedAt: nullable(date()), createdAt: date(), updatedAt: date(), revokedAt: nullable(date())
  }, ["credentialId", "scope", "status", "createdAt", "updatedAt"]),
  ConnectionCredentialMutation: obj({
    credentialId: uuid(), scope: str({ enum: ["personal", "tenant_shared"] }),
    status: str(), expiresAt: nullable(date())
  }, ["credentialId", "status"]),
  ConnectionCredentialValidation: obj({
    credentialId: uuid(), status: str({ enum: ["active", "invalid"] }),
    statusCode: nullable(integer())
  }, ["credentialId", "status"]),
  ToolTest: obj({
    arguments: { type: "object", additionalProperties: true }
  }, ["arguments"]),
  Tool: obj({
    id: uuid(), ownerScope: str({ enum: ["platform", "tenant"] }),
    tenantId: nullable(uuid()), connectionId: nullable(uuid()),
    namespace: str({ maxLength: 100 }), internalName: str({ maxLength: 160 }),
    externalName: str({ maxLength: 160 }), description: str({ maxLength: 2000 }),
    status: str({ enum: ["draft", "published", "disabled", "deprecated"] }),
    riskLevel: str({ enum: ["low", "medium", "high"] }),
    createdAt: date(), updatedAt: date()
  }, ["id", "ownerScope", "namespace", "internalName", "externalName", "description",
    "status", "riskLevel", "createdAt", "updatedAt"]),
  ToolVersion: obj({
    id: uuid(), toolId: uuid(), version: integer({ minimum: 1 }),
    inputSchema: { type: "object" }, executionConfig: { type: "object" },
    responseMapping: nullable({ type: "object" }), confirmationPolicy: { type: "object" },
    idempotencyPolicy: { type: "object" }, createdAt: date()
  }, ["id", "toolId", "version", "inputSchema", "executionConfig",
    "confirmationPolicy", "idempotencyPolicy", "createdAt"]),
  ToolDraftCreate: obj({
    namespace: str({ maxLength: 100 }), internalName: str({ maxLength: 160 }),
    externalName: str({ maxLength: 160 }), description: str({ maxLength: 2000 }),
    riskLevel: str({ enum: ["low", "medium", "high"] }),
    connectionId: nullable(uuid()), inputSchema: { type: "object" },
    executionConfig: { type: "object" }, responseMapping: nullable({ type: "object" }),
    confirmationPolicy: { type: "object" }, idempotencyPolicy: { type: "object" }
  }, ["namespace", "internalName", "externalName", "description", "riskLevel",
    "inputSchema", "executionConfig", "confirmationPolicy", "idempotencyPolicy"]),
  ToolPublishRequest: obj({ versionId: uuid() }, ["versionId"]),
  ToolRollbackRequest: obj({ versionId: uuid() }, ["versionId"]),
  Skill: obj({
    id: uuid(), ownerScope: str({ enum: ["platform", "tenant"] }),
    tenantId: nullable(uuid()), name: str({ maxLength: 160 }), description: str({ maxLength: 2000 }),
    status: str({ enum: ["draft", "published", "disabled", "deprecated"] }),
    currentVersion: nullable(integer({ minimum: 1 })), createdAt: date(), updatedAt: date()
  }, ["id", "ownerScope", "name", "description", "status", "createdAt", "updatedAt"]),
  SkillCreate: obj({
    name: str({ pattern: "^[a-z][a-z0-9-]{0,159}$" }),
    description: str({ maxLength: 2000 }),
    content: str({ minLength: 1, maxLength: 262144 })
  }, ["name", "description", "content"]),
  SkillVersion: obj({
    id: uuid(), skillId: uuid(), version: integer({ minimum: 1 }),
    content: str(), contentDigest: str({ pattern: "^[0-9a-f]{64}$" }), createdAt: date()
  }, ["id", "skillId", "version", "content", "contentDigest", "createdAt"]),
  SkillPublishRequest: obj({ version: integer({ minimum: 1 }) }, ["version"]),
  Task: obj({
    id: uuid(), tenantId: uuid(), createdBy: uuid(), connectionId: nullable(uuid()),
    toolId: uuid(), toolVersionId: uuid(),
    status: str({ enum: ["queued", "running", "succeeded", "failed", "cancelled", "expired"] }),
    priority: integer({ minimum: -100, maximum: 100 }),
    input: { type: "object" }, output: nullable({}), errorCode: nullable(str({ maxLength: 80 })),
    errorMessage: nullable(str({ maxLength: 2000 })),
    scheduledAt: date(), startedAt: nullable(date()), completedAt: nullable(date()),
    expiresAt: nullable(date()), createdAt: date(), updatedAt: date()
  }, ["id", "tenantId", "createdBy", "toolId", "toolVersionId", "status", "priority",
    "input", "scheduledAt", "createdAt", "updatedAt"]),
  TaskCreate: obj({
    toolId: uuid(), toolVersionId: uuid(), connectionId: nullable(uuid()),
    input: { type: "object" }, idempotencyKey: str({ minLength: 1, maxLength: 200 }),
    scheduledAt: date(), expiresAt: date()
  }, ["toolId", "toolVersionId", "input", "idempotencyKey"]),
  TaskAttempt: obj({
    id: uuid(), taskId: uuid(), attemptNumber: integer({ minimum: 1 }),
    workerId: nullable(str({ maxLength: 160 })),
    status: str({ enum: ["running", "succeeded", "failed", "cancelled"] }),
    startedAt: date(), finishedAt: nullable(date()),
    errorCode: nullable(str({ maxLength: 80 })), errorMessage: nullable(str({ maxLength: 2000 }))
  }, ["id", "taskId", "attemptNumber", "status", "startedAt"]),
  File: obj({
    id: uuid(), storageProvider: str({ enum: ["oss", "s3", "r2"] }),
    bucket: str({ maxLength: 255 }), objectKey: str(), originalFilename: str({ maxLength: 512 }),
    contentType: str({ maxLength: 160 }), sizeBytes: integer({ minimum: 0 }),
    checksumSha256: str({ pattern: "^[0-9a-f]{64}$" }),
    status: str({ enum: ["pending", "available", "quarantined", "deleted"] }), createdAt: date()
  }, ["id", "storageProvider", "bucket", "objectKey", "originalFilename", "contentType",
    "sizeBytes", "checksumSha256", "status", "createdAt"]),
  DownloadUrl: obj({ url: str({ format: "uri" }), expiresAt: date() }, ["url", "expiresAt"]),
  OpenApiImportCreate: obj({
    sourceUrl: str({ maxLength: 4096 }), document: str({ maxLength: 4 * 1024 * 1024 }),
    options: obj({
      namespace: str({ pattern: "^[a-z][a-z0-9_-]{0,99}$" }),
      connectionId: uuid(), timeoutMs: integer({ minimum: 1 }),
      maxResponseBytes: integer({ minimum: 1 }),
      includeOperations: arr(str({ maxLength: 200 })),
      excludeTags: arr(str({ maxLength: 100 }))
    }, ["namespace"])
  }),
  OpenApiImport: obj({
    importId: uuid(), status: str({ enum: ["queued", "processing", "succeeded", "failed", "cancelled"] }),
    createdAt: date(), completedAt: nullable(date()), result: nullable({ type: "object" }),
    errorCode: nullable(str()), errorMessage: nullable(str())
  }, ["importId", "status"]),
  OpenApiCandidate: obj({
    operationId: str(), method: str({ enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] }),
    path: str(), summary: str(), tags: arr(str()),
    riskLevel: str({ enum: ["low", "medium", "high"] }), supported: bool(),
    unsupportedReason: str()
  }, ["operationId", "method", "path", "summary", "tags", "riskLevel", "supported"]),
  OpenApiSelection: obj({ operationIds: arr(str({ maxLength: 200 })) }, ["operationIds"]),
  McpClient: obj({
    id: uuid(), ownerScope: str({ enum: ["platform", "tenant"] }), tenantId: nullable(uuid()),
    externalClientId: str(), clientName: str({ maxLength: 160 }),
    registrationType: str({ enum: ["pre_registered", "dynamic"] }),
    redirectUris: arr(str()), status: str({ enum: ["active", "disabled"] }),
    createdAt: date(), updatedAt: date()
  }, ["id", "ownerScope", "externalClientId", "clientName", "registrationType",
    "redirectUris", "status", "createdAt", "updatedAt"]),
  OauthAuthorization: obj({
    id: uuid(), userId: uuid(), mcpClientId: uuid(), clientName: nullable(str()),
    externalClientId: nullable(str()), clientStatus: nullable(str()),
    authorizationServerIssuer: str(), resourceAudience: str(), scopes: arr(str()),
    expiresAt: date(), revokedAt: nullable(date()), createdAt: date(), active: bool()
  }, ["id", "userId", "mcpClientId", "authorizationServerIssuer", "resourceAudience",
    "scopes", "expiresAt", "createdAt", "active"]),
  AuditLog: obj({
    id: uuid(), actorType: str(), actorUserId: nullable(uuid()), action: str(),
    resourceType: str(), resourceId: nullable(uuid()),
    outcome: str({ enum: ["success", "denied", "failure"] }),
    requestId: nullable(str()), ipHash: nullable(str()), userAgentHash: nullable(str()),
    metadata: { type: "object" }, createdAt: date()
  }, ["id", "actorType", "action", "resourceType", "outcome", "metadata", "createdAt"]),
  UsageRecord: obj({
    id: uuid(), subjectType: str({ enum: ["tenant", "user", "connection", "tool"] }),
    subjectId: nullable(uuid()), metric: str(), quantity: integer({ minimum: 0 }),
    unit: str(), periodStart: date(), periodEnd: date(), sourceType: str(),
    sourceId: nullable(uuid()), createdAt: date()
  }, ["id", "subjectType", "metric", "quantity", "unit", "periodStart", "periodEnd",
    "sourceType", "createdAt"]),
  McpTool: obj({
    name: str({ maxLength: 261 }), description: str({ maxLength: 2000 }),
    inputSchema: { type: "object" }, version: integer({ minimum: 1 })
  }, ["name", "description", "inputSchema", "version"]),
  McpToolCall: obj({
    requestId: str({ maxLength: 160 }), authorizationId: str({ maxLength: 256 }),
    toolName: str({ maxLength: 261 }), arguments: { type: "object" },
    deadline: date(), confirmationId: str({ maxLength: 200 })
  }, ["requestId", "toolName", "arguments"]),
  McpToolResult: obj({
    requestId: str({ maxLength: 160 }), status: str({ enum: ["succeeded", "failed"] }),
    content: arr(obj({ type: str({ enum: ["text"] }), text: str() }, ["type", "text"]))
  }, ["requestId", "status", "content"]),
  AuthorizationIntrospection: obj({
    authorizationId: str(), active: bool(), tenantId: uuid(), scopes: arr(str())
  }, ["authorizationId", "active"]),
  CancelRequest: obj({ requestId: str({ maxLength: 160 }) }, ["requestId"])
};

const list = (name) => obj({ items: arr(ref(name)) }, ["items"]);

function envelope(dataSchema) {
  return obj({ code: integer({ enum: [0] }), message: str(), data: dataSchema }, ["code", "message", "data"]);
}

function response(description, schema) {
  return { description, content: { "application/json": { schema } } };
}

function errors(statuses) {
  const result = {};
  for (const status of statuses) {
    result[status] = {
      description: {
        400: "参数或 Schema 不合法", 401: "身份无效或会话过期", 403: "授权/租户成员校验失败",
        404: "资源不存在或不可见", 409: "状态冲突或幂等键冲突", 413: "请求/响应超限",
        429: "限流", 500: "内部错误", 502: "上游错误", 504: "上游超时"
      }[status] ?? "错误",
      content: { "application/json": { schema: ref("Error") } }
    };
  }
  return result;
}

const pathParam = (name) => ({ name, in: "path", required: true, schema: uuid() });
const queryParam = (name, schema, description) => ({ name, in: "query", schema, description });
const idempotencyHeader = { name: "Idempotency-Key", in: "header", schema: str({ maxLength: 200 }) };

function operation({ id, tag, summary, data, status = 200, body, bodyContentType = "application/json",
  params = [], publicOp = false, internal = false, idempotent = false,
  errorStatuses = [400, 401, 403, 500] }) {
  const responses = { [status]: response("成功", envelope(data)) , ...errors(errorStatuses) };
  if (status === 204) delete responses[status];
  const effectiveParams = idempotent && !params.some((item) => item.name === "Idempotency-Key")
    ? [...params, idempotencyHeader] : params;
  return {
    operationId: id, tags: [tag], summary,
    ...(publicOp ? { security: [] } : internal ? { security: [{ serviceBearer: [] }] } : {}),
    ...(effectiveParams.length ? { parameters: effectiveParams } : {}),
    ...(idempotent ? { "x-idempotent": true } : {}),
    ...(body ? { requestBody: { required: true, content: { [bodyContentType]: { schema: body } } } } : {}),
    responses: status === 204 ? { 204: { description: "已处理" }, ...errors(errorStatuses) } : responses
  };
}

const redirect = (id, tag, summary) => ({
  operationId: id, tags: [tag], summary, security: [],
  responses: { 302: { description: "浏览器重定向" }, ...errors([400, 500]) }
});

const paths = {
  "/api/auth/login": { get: redirect("authLogin", "Auth", "开始 OIDC 登录") },
  "/api/auth/callback": { get: redirect("authCallback", "Auth", "OIDC 回调") },
  "/api/auth/session": {
    get: operation({ id: "authSession", tag: "Auth", summary: "读取当前会话",
      data: nullable(ref("Session")), errorStatuses: [401, 500] })
  },
  "/api/auth/logout": {
    post: operation({ id: "authLogout", tag: "Auth", summary: "注销会话", data: null, status: 204 })
  },
  "/api/health/live": {
    get: operation({ id: "healthLive", tag: "System", summary: "存活检查", data: ref("Health"),
      publicOp: true, errorStatuses: [] })
  },
  "/api/health/ready": {
    get: operation({ id: "healthReady", tag: "System", summary: "就绪检查", data: ref("Health"),
      publicOp: true, errorStatuses: [500] })
  },
  "/api/v1/tenant-context": {
    get: operation({ id: "getTenantContext", tag: "Tenant", summary: "当前租户上下文",
      data: ref("TenantContext"), errorStatuses: [401, 403, 500] })
  },
  "/api/v1/tenants": {
    get: operation({ id: "listTenants", tag: "Tenant", summary: "当前用户租户列表",
      data: list("Tenant"), errorStatuses: [401, 500] }),
    post: operation({ id: "createTenant", tag: "Tenant", summary: "创建租户", data: ref("Tenant"),
      status: 201, body: ref("TenantCreate"), errorStatuses: [400, 401, 409, 500] })
  },
  "/api/v1/tenants/{tenantId}/switch": {
    post: operation({ id: "switchTenant", tag: "Tenant", summary: "切换当前租户",
      data: ref("TenantContext"), params: [pathParam("tenantId")],
      errorStatuses: [401, 403, 404, 500] })
  },
  "/api/v1/tenants/{tenantId}/members": {
    get: operation({ id: "listTenantMembers", tag: "Tenant", summary: "成员列表",
      data: list("Member"), params: [pathParam("tenantId")], errorStatuses: [401, 403, 500] })
  },
  "/api/v1/tenants/{tenantId}/members/{memberId}": {
    patch: operation({ id: "changeMemberRole", tag: "Tenant", summary: "修改成员角色",
      data: ref("Member"), params: [pathParam("tenantId"), pathParam("memberId")],
      body: ref("MemberRoleUpdate"), errorStatuses: [400, 401, 403, 404, 409, 500] }),
    delete: operation({ id: "removeMember", tag: "Tenant", summary: "移除成员",
      data: null, status: 204, params: [pathParam("tenantId"), pathParam("memberId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/tenants/{tenantId}/invitations": {
    get: operation({ id: "listInvitations", tag: "Tenant", summary: "邀请列表",
      data: list("InvitationSummary"), params: [pathParam("tenantId")], errorStatuses: [401, 403, 500] }),
    post: operation({ id: "createInvitation", tag: "Tenant", summary: "创建邀请",
      data: ref("Invitation"), status: 201, params: [pathParam("tenantId")],
      body: ref("InvitationCreate"), errorStatuses: [400, 401, 403, 409, 500] })
  },
  "/api/v1/tenants/{tenantId}/invitations/{invitationId}/revoke": {
    post: operation({ id: "revokeInvitation", tag: "Tenant", summary: "撤销邀请",
      data: null, status: 204, params: [pathParam("tenantId"), pathParam("invitationId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/invitations/accept": {
    post: operation({ id: "acceptInvitation", tag: "Tenant", summary: "接受邀请",
      data: ref("Tenant"), body: ref("InvitationAccept"),
      errorStatuses: [400, 401, 403, 404, 409, 500] })
  },
  "/api/v1/connections": {
    get: operation({ id: "listConnections", tag: "Connection", summary: "连接列表",
      data: list("Connection"), errorStatuses: [401, 403, 500] }),
    post: operation({ id: "createConnection", tag: "Connection", summary: "创建连接",
      data: ref("Connection"), status: 201, body: ref("ConnectionCreate"), idempotent: true,
      errorStatuses: [400, 401, 403, 409, 500] })
  },
  "/api/v1/connections/{connectionId}": {
    get: operation({ id: "getConnection", tag: "Connection", summary: "连接详情",
      data: ref("Connection"), params: [pathParam("connectionId")],
      errorStatuses: [401, 403, 404, 500] }),
    patch: operation({ id: "updateConnection", tag: "Connection", summary: "修改连接",
      data: ref("Connection"), params: [pathParam("connectionId")], body: ref("ConnectionUpdate"),
      errorStatuses: [400, 401, 403, 404, 409, 500] }),
    delete: operation({ id: "deleteConnection", tag: "Connection", summary: "删除连接",
      data: null, status: 204, params: [pathParam("connectionId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/connections/{connectionId}/test": {
    post: operation({ id: "testConnection", tag: "Connection", summary: "连接可达性测试",
      data: ref("ConnectionTestResult"), params: [pathParam("connectionId")],
      errorStatuses: [401, 403, 404, 409, 429, 500, 502, 504] })
  },
  "/api/v1/connections/{connectionId}/enable": {
    post: operation({ id: "enableConnection", tag: "Connection", summary: "启用连接",
      data: ref("Connection"), params: [pathParam("connectionId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/connections/{connectionId}/disable": {
    post: operation({ id: "disableConnection", tag: "Connection", summary: "停用连接",
      data: ref("Connection"), params: [pathParam("connectionId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/connections/{connectionId}/credentials": {
    get: operation({ id: "listConnectionCredentials", tag: "Connection", summary: "脱敏凭证列表",
      data: list("ConnectionCredentialSummary"), params: [pathParam("connectionId")],
      errorStatuses: [401, 403, 404, 500] }),
    post: operation({ id: "createConnectionCredential", tag: "Connection", summary: "添加或替换业务凭证",
      data: ref("ConnectionCredentialMutation"), status: 201, params: [pathParam("connectionId")],
      body: ref("ConnectionCredentialCreate"), idempotent: true,
      errorStatuses: [400, 401, 403, 404, 409, 413, 422, 500] })
  },
  "/api/v1/credentials/{credentialId}": {
    delete: operation({ id: "deleteConnectionCredential", tag: "Connection", summary: "删除凭证元数据与密文",
      data: null, status: 204, params: [pathParam("credentialId")],
      errorStatuses: [401, 403, 404, 500] })
  },
  "/api/v1/credentials/{credentialId}/validate": {
    post: operation({ id: "validateConnectionCredential", tag: "Connection", summary: "验证业务凭证",
      data: ref("ConnectionCredentialValidation"), params: [pathParam("credentialId")],
      errorStatuses: [401, 403, 404, 409, 422, 500, 502, 504] })
  },
  "/api/v1/credentials/{credentialId}/replace": {
    post: operation({ id: "replaceConnectionCredential", tag: "Connection", summary: "验证并替换业务凭证",
      data: ref("ConnectionCredentialMutation"), params: [pathParam("credentialId")],
      body: ref("ConnectionCredentialReplace"), idempotent: true,
      errorStatuses: [400, 401, 403, 404, 409, 422, 500] })
  },
  "/api/v1/credentials/{credentialId}/revoke": {
    post: operation({ id: "revokeConnectionCredential", tag: "Connection", summary: "撤销业务凭证",
      data: ref("ConnectionCredentialMutation"), params: [pathParam("credentialId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/providers": {
    get: operation({ id: "listProviders", tag: "Provider", summary: "Provider 配置列表",
      data: list("ProviderConfig"), errorStatuses: [401, 403, 500] }),
    post: operation({ id: "createProvider", tag: "Provider", summary: "创建 Provider 配置",
      data: ref("ProviderConfig"), status: 201, body: ref("ProviderConfigCreate"), idempotent: true,
      errorStatuses: [400, 401, 403, 409, 500] })
  },
  "/api/v1/providers/{providerConfigId}": {
    patch: operation({ id: "updateProvider", tag: "Provider", summary: "修改 Provider 配置",
      data: ref("ProviderConfig"), params: [pathParam("providerConfigId")],
      body: ref("ProviderConfigUpdate"),
      errorStatuses: [400, 401, 403, 404, 409, 500] })
  },
  "/api/v1/providers/{providerConfigId}/credentials": {
    get: operation({ id: "listProviderCredentials", tag: "Provider", summary: "凭证状态列表",
      data: list("ProviderCredentialSummary"), params: [pathParam("providerConfigId")],
      errorStatuses: [401, 403, 404, 500] }),
    post: operation({ id: "createProviderCredential", tag: "Provider", summary: "添加或替换 BYOK Key",
      data: ref("ProviderCredentialSummary"), status: 201, params: [pathParam("providerConfigId")],
      body: ref("ProviderCredentialCreate"), idempotent: true,
      errorStatuses: [400, 401, 403, 404, 409, 413, 422, 500] })
  },
  "/api/v1/provider-credentials/{credentialId}/validate": {
    post: operation({ id: "validateProviderCredential", tag: "Provider", summary: "验证 BYOK Key",
      data: ref("ProviderCredentialValidation"), params: [pathParam("credentialId")],
      errorStatuses: [401, 403, 404, 409, 422, 500] })
  },
  "/api/v1/provider-credentials/{credentialId}/revoke": {
    post: operation({ id: "revokeProviderCredential", tag: "Provider", summary: "撤销 BYOK Key",
      data: ref("ProviderCredentialMutation"), params: [pathParam("credentialId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/providers/{providerConfigId}/test": {
    post: operation({ id: "testProvider", tag: "Provider", summary: "使用当前凭证测试 Provider",
      data: obj({ providerConfigId: uuid(), valid: bool() }, ["providerConfigId", "valid"]),
      params: [pathParam("providerConfigId")],
      errorStatuses: [401, 403, 404, 409, 500, 502, 504] })
  },
  "/api/v1/tools": {
    get: operation({ id: "listTools", tag: "Tool", summary: "可发现工具列表",
      data: list("Tool"), errorStatuses: [401, 403, 500] }),
    post: operation({ id: "createToolDraft", tag: "Tool", summary: "创建 Tool Draft",
      data: ref("Tool"), status: 201, body: ref("ToolDraftCreate"), idempotent: true,
      errorStatuses: [400, 401, 403, 409, 500] })
  },
  "/api/v1/tools/{toolId}": {
    get: operation({ id: "getTool", tag: "Tool", summary: "工具详情与版本",
      data: obj({ tool: ref("Tool"), versions: arr(ref("ToolVersion")) }, ["tool", "versions"]),
      params: [pathParam("toolId")], errorStatuses: [401, 403, 404, 500] }),
    patch: operation({ id: "updateToolDraft", tag: "Tool", summary: "修改 Tool Draft",
      data: obj({ tool: ref("Tool"), version: ref("ToolVersion") }, ["tool", "version"]),
      params: [pathParam("toolId")], body: ref("ToolDraftCreate"),
      errorStatuses: [400, 401, 403, 404, 409, 500] })
  },
  "/api/v1/tools/{toolId}/test": {
    post: operation({ id: "testTool", tag: "Tool", summary: "受控测试执行",
      data: { type: "object" }, params: [pathParam("toolId")], body: ref("ToolTest"), idempotent: true,
      errorStatuses: [400, 401, 403, 404, 409, 429, 500, 502, 504] })
  },
  "/api/v1/tools/{toolId}/publish": {
    post: operation({ id: "publishTool", tag: "Tool", summary: "发布指定版本",
      data: ref("Tool"), params: [pathParam("toolId")], body: ref("ToolPublishRequest"),
      errorStatuses: [400, 401, 403, 404, 409, 500] })
  },
  "/api/v1/tools/{toolId}/disable": {
    post: operation({ id: "disableTool", tag: "Tool", summary: "禁用工具",
      data: ref("Tool"), params: [pathParam("toolId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/tools/{toolId}/deprecate": {
    post: operation({ id: "deprecateTool", tag: "Tool", summary: "弃用工具",
      data: ref("Tool"), params: [pathParam("toolId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/tools/{toolId}/versions": {
    get: operation({ id: "listToolVersions", tag: "Tool", summary: "版本历史",
      data: list("ToolVersion"), params: [pathParam("toolId")],
      errorStatuses: [401, 403, 404, 500] })
  },
  "/api/v1/tools/{toolId}/rollback": {
    post: operation({ id: "rollbackTool", tag: "Tool", summary: "回滚到指定版本",
      data: ref("Tool"), params: [pathParam("toolId")], body: ref("ToolRollbackRequest"),
      errorStatuses: [400, 401, 403, 404, 409, 500] })
  },
  "/api/v1/skills": {
    get: operation({ id: "listSkills", tag: "Skill", summary: "Skill 列表",
      data: list("Skill"), errorStatuses: [401, 403, 500] }),
    post: operation({ id: "createSkill", tag: "Skill", summary: "创建 Skill Draft",
      data: obj({ skill: ref("Skill"), version: ref("SkillVersion") }, ["skill", "version"]),
      status: 201, body: ref("SkillCreate"), idempotent: true,
      errorStatuses: [400, 401, 403, 409, 413, 500] })
  },
  "/api/v1/skills/{skillId}": {
    get: operation({ id: "getSkill", tag: "Skill", summary: "Skill 详情与版本",
      data: obj({ skill: ref("Skill"), versions: arr(ref("SkillVersion")) }, ["skill", "versions"]),
      params: [pathParam("skillId")], errorStatuses: [401, 403, 404, 500] }),
    patch: operation({ id: "updateSkillDraft", tag: "Skill", summary: "修改 Skill Draft 并追加版本",
      data: ref("SkillVersion"), params: [pathParam("skillId")], body: ref("SkillCreate"),
      errorStatuses: [400, 401, 403, 404, 409, 413, 500] })
  },
  "/api/v1/skills/{skillId}/publish": {
    post: operation({ id: "publishSkill", tag: "Skill", summary: "发布 Skill 版本",
      data: ref("Skill"), params: [pathParam("skillId")], body: ref("SkillPublishRequest"),
      errorStatuses: [400, 401, 403, 404, 409, 500] })
  },
  "/api/v1/skills/{skillId}/disable": {
    post: operation({ id: "disableSkill", tag: "Skill", summary: "禁用 Skill",
      data: ref("Skill"), params: [pathParam("skillId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/skills/{skillId}/versions": {
    get: operation({ id: "listSkillVersions", tag: "Skill", summary: "Skill 版本历史",
      data: list("SkillVersion"), params: [pathParam("skillId")],
      errorStatuses: [401, 403, 404, 500] })
  },
  "/api/v1/tasks": {
    get: operation({ id: "listTasks", tag: "Task", summary: "任务列表",
      data: list("Task"), params: [queryParam("limit", integer({ minimum: 1, maximum: 200 }))],
      errorStatuses: [401, 403, 500] }),
    post: operation({ id: "createTask", tag: "Task", summary: "创建异步任务",
      data: ref("Task"), status: 202, body: ref("TaskCreate"), idempotent: true,
      params: [idempotencyHeader],
      errorStatuses: [400, 401, 403, 409, 413, 500] })
  },
  "/api/v1/tasks/{taskId}": {
    get: operation({ id: "getTask", tag: "Task", summary: "任务状态与尝试记录",
      data: obj({ task: ref("Task"), attempts: arr(ref("TaskAttempt")) }, ["task", "attempts"]),
      params: [pathParam("taskId")], errorStatuses: [401, 403, 404, 500] })
  },
  "/api/v1/tasks/{taskId}/cancel": {
    post: operation({ id: "cancelTask", tag: "Task", summary: "取消任务",
      data: ref("Task"), params: [pathParam("taskId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/files": {
    post: operation({ id: "uploadFile", tag: "File", summary: "上传文件",
      data: obj({ file: ref("File") }, ["file"]), status: 201,
      bodyContentType: "multipart/form-data",
      body: obj({ file: str({ format: "binary" }), taskId: uuid() }, ["file"]),
      errorStatuses: [400, 401, 403, 413, 429, 500] })
  },
  "/api/v1/files/{fileId}": {
    get: operation({ id: "getFile", tag: "File", summary: "文件元信息",
      data: ref("File"), params: [pathParam("fileId")],
      errorStatuses: [401, 403, 404, 500] }),
    delete: operation({ id: "deleteFile", tag: "File", summary: "删除文件",
      data: null, status: 204, params: [pathParam("fileId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/files/{fileId}/download-url": {
    post: operation({ id: "createFileDownloadUrl", tag: "File", summary: "生成短期下载 URL",
      data: ref("DownloadUrl"), params: [pathParam("fileId")],
      errorStatuses: [401, 403, 404, 500] })
  },
  "/api/v1/openapi/imports": {
    post: operation({ id: "createOpenApiImport", tag: "OpenAPI", summary: "创建异步导入任务",
      data: ref("OpenApiImport"), status: 202, body: ref("OpenApiImportCreate"), idempotent: true,
      errorStatuses: [400, 401, 403, 409, 413, 500] })
  },
  "/api/v1/openapi/imports/{importId}": {
    get: operation({ id: "getOpenApiImport", tag: "OpenAPI", summary: "查询导入状态与结果",
      data: ref("OpenApiImport"), params: [pathParam("importId")],
      errorStatuses: [401, 403, 404, 500] })
  },
  "/api/v1/openapi/imports/{importId}/candidates": {
    get: operation({ id: "listOpenApiCandidates", tag: "OpenAPI", summary: "候选 API 列表",
      data: obj({ candidates: arr(ref("OpenApiCandidate")) }, ["candidates"]),
      params: [pathParam("importId")], errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/openapi/imports/{importId}/selection": {
    post: operation({ id: "selectOpenApiCandidates", tag: "OpenAPI", summary: "保存候选选择",
      data: obj({ importId: uuid(), selectedOperations: arr(str()) }, ["importId", "selectedOperations"]),
      params: [pathParam("importId")], body: ref("OpenApiSelection"),
      errorStatuses: [400, 401, 403, 404, 409, 500] })
  },
  "/api/v1/openapi/imports/{importId}/drafts": {
    post: operation({ id: "createOpenApiDrafts", tag: "OpenAPI", summary: "生成 Tool Draft",
      data: obj({ importId: uuid(),
        drafts: arr(obj({ toolId: uuid(), externalName: str() }, ["toolId", "externalName"])) },
      ["importId", "drafts"]), params: [pathParam("importId")], idempotent: true,
      errorStatuses: [400, 401, 403, 404, 409, 500] })
  },
  "/api/v1/openapi/imports/{importId}/cancel": {
    post: operation({ id: "cancelOpenApiImport", tag: "OpenAPI", summary: "取消导入",
      data: obj({ importId: uuid(), status: str({ enum: ["cancelled"] }) }, ["importId", "status"]),
      params: [pathParam("importId")], errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/mcp-clients": {
    get: operation({ id: "listMcpClients", tag: "MCPClient", summary: "MCP 客户端列表",
      data: list("McpClient"), errorStatuses: [401, 403, 500] })
  },
  "/api/v1/oauth-authorizations": {
    get: operation({ id: "listOauthAuthorizations", tag: "MCPClient", summary: "租户授权记录",
      data: list("OauthAuthorization"), params: [queryParam("limit", integer({ minimum: 1, maximum: 200 }))],
      errorStatuses: [401, 403, 500] })
  },
  "/api/v1/oauth-authorizations/{authorizationId}/revoke": {
    post: operation({ id: "revokeOauthAuthorization", tag: "MCPClient", summary: "撤销授权",
      data: obj({ authorizationId: str(), active: bool(), revokedAt: date() },
        ["authorizationId", "active"]), params: [pathParam("authorizationId")],
      errorStatuses: [401, 403, 404, 409, 500] })
  },
  "/api/v1/audit-logs": {
    get: operation({ id: "listAuditLogs", tag: "Audit", summary: "审计查询",
      data: list("AuditLog"), params: [
        queryParam("limit", integer({ minimum: 1, maximum: 500 })),
        queryParam("action", str()), queryParam("resourceType", str()),
        queryParam("outcome", str({ enum: ["success", "denied", "failure"] })),
        queryParam("from", str()), queryParam("to", str())
      ], errorStatuses: [400, 401, 403, 500] })
  },
  "/api/v1/usage": {
    get: operation({ id: "getUsageSummary", tag: "Usage", summary: "用量汇总",
      data: obj({ from: date(), to: date(), items: arr(ref("UsageRecord")) },
        ["from", "to", "items"]),
      params: [queryParam("from", str()), queryParam("to", str()),
        queryParam("limit", integer({ minimum: 1, maximum: 500 }))],
      errorStatuses: [400, 401, 403, 500] })
  },
  "/api/v1/usage/{category}": {
    get: operation({ id: "getUsageByCategory", tag: "Usage", summary: "按分类读取用量",
      data: obj({ from: date(), to: date(), items: arr(ref("UsageRecord")) },
        ["from", "to", "items"]),
      params: [pathParam("category"),
        queryParam("from", str()), queryParam("to", str()),
        queryParam("limit", integer({ minimum: 1, maximum: 500 }))],
      errorStatuses: [400, 401, 403, 500] })
  },
  "/internal/v1/mcp/tools/list": {
    post: operation({ id: "internalListTools", tag: "InternalMCP", summary: "MCP 工具发现",
      data: obj({ tools: arr(ref("McpTool")) }, ["tools"]), internal: true,
      body: obj({ requestId: str({ maxLength: 160 }), authorizationId: str({ maxLength: 256 }) },
        ["requestId"]),
      errorStatuses: [400, 401, 403, 500] })
  },
  "/internal/v1/mcp/tools/call": {
    post: operation({ id: "internalCallTool", tag: "InternalMCP", summary: "MCP 工具调用",
      data: ref("McpToolResult"), internal: true, body: ref("McpToolCall"),
      errorStatuses: [400, 401, 403, 404, 409, 429, 500, 502, 504] })
  },
  "/internal/v1/mcp/authorization/introspect": {
    post: operation({ id: "internalIntrospectAuthorization", tag: "InternalMCP",
      summary: "复核 OAuth 授权状态", data: ref("AuthorizationIntrospection"), internal: true,
      body: obj({ authorizationId: str({ maxLength: 256 }) }, ["authorizationId"]),
      errorStatuses: [400, 401, 403, 500] })
  },
  "/internal/v1/mcp/requests/{requestId}/cancel": {
    post: operation({ id: "internalCancelRequest", tag: "InternalMCP", summary: "取消可取消的执行",
      data: ref("CancelRequest"), internal: true, params: [pathParam("requestId")],
      errorStatuses: [400, 401, 403, 404, 409, 500] })
  }
};

const spec = {
  openapi: "3.0.3",
  info: {
    title: "MCP SaaS API",
    version: "1.0.0",
    description: "已排期 SaaS API、内部 MCP API 与错误语义的机器契约。"
  },
  servers: [{ url: "/", description: "同源部署" }],
  tags: [
    { name: "System" }, { name: "Auth" }, { name: "Tenant" }, { name: "Connection" },
    { name: "Provider" }, { name: "Tool" }, { name: "Skill" }, { name: "Task" },
    { name: "File" }, { name: "OpenAPI" }, { name: "MCPClient" },
    { name: "Audit" }, { name: "Usage" }, { name: "InternalMCP" }
  ],
  security: [{ session: [] }],
  paths,
  components: {
    securitySchemes: {
      session: { type: "apiKey", in: "cookie", name: "mcp_session" },
      bearer: { type: "http", scheme: "bearer" },
      serviceBearer: {
        type: "http", scheme: "bearer",
        description: "内部服务身份（生产优先 mTLS，回退短期 audience 限定签名令牌）"
      }
    },
    schemas
  }
};

await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(spec, null, 2)}\n`, "utf8");
console.log(`generated ${output}`);