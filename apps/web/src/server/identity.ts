import { createDatabase, IdentityRepository, McpAuthorizationRepository, PlatformAdminRepository, TenantRepository, UserSessionRepository, TaskRepository, ToolRepository, withTenantContext } from "@mcp/database";
import { IdentityService } from "@/modules/identity/identity-service";
import type { PlatformSession } from "@/modules/identity/identity-service";
import { OidcProviderAdapter, parseOidcConfig } from "@/modules/identity/oidc-provider";
import { ConnectionService } from "@/modules/connections/connection-service";
import { CredentialService } from "@/modules/credentials/credential-service";
import { ConnectorCredentialValidator } from "@/modules/credentials/connector-credential-validator";
import { ProviderCredentialService } from "@/modules/credentials/provider-credential-service";
import { createConfiguredKeyEncryption } from "@/modules/credentials/openbao-transit-adapter";
import {
  ProviderConfigService,
  ProviderCredentialValidator,
  ProviderRuntimeService
} from "@/modules/providers";
import { SkillRuntimeCatalog, SkillService } from "@/modules/skills";
import { DatabaseOpenApiImportAuthorizer, OpenApiImportService, OpenApiImportJobService } from "@/modules/openapi";
import { ToolRegistryService } from "@/modules/tools/registry";
import { TaskService } from "@/modules/tasks";
import { McpAuthorizationService } from "@/modules/authorization";
import { TenantService } from "@/modules/tenant/tenant-service";
import { AuditService } from "@/modules/audit/audit-service";
import { UsageService } from "@/modules/usage/usage-service";
import { FileService } from "@/modules/files/file-service";
import type { ObjectStorage } from "@mcp/core";
import { InternalServiceAuthenticator } from "@mcp/contracts";
import { getInternalReplayProtectionStore } from "@/server/redis-replay-store";
import { assertMcpAuthorization } from "@/server/internal-api";
import type { InternalServiceClaims } from "@mcp/contracts";
import {
  DatabaseToolExecutionAuditWriter,
  DatabaseToolExecutionAuthorizer,
  DatabaseToolExecutionCatalog,
  DatabaseToolConfirmationStore,
  RestToolExecutionEngine,
  ToolExecutionService,
  TrademarkToolExecutionEngine
} from "@/modules/tools/execution";
import { TrademarkImportAdapter } from "../../../../adapters/trademark/dist/index.js";
import { SecureHttpConnector } from "../../../../adapters/rest/dist/index.js";

type OidcRuntime = {
  oidc: OidcProviderAdapter;
  config: ReturnType<typeof parseOidcConfig>;
};

let oidcRuntime: OidcRuntime | undefined;
let databaseConnection: ReturnType<typeof createDatabase> | undefined;
let secureConnector: SecureHttpConnector | undefined;

function getOidcRuntime(): OidcRuntime {
  // 延迟初始化：构建阶段不读取密钥或发起外部请求；同一 Web 进程复用 Discovery/JWKS 缓存。
  oidcRuntime ??= (() => {
    const config = parseOidcConfig();
    return { oidc: new OidcProviderAdapter(config), config };
  })();
  return oidcRuntime;
}

function getDatabase() {
  // Web 进程复用数据库连接池；租户模块与身份模块共享同一连接生命周期。
  databaseConnection ??= createDatabase();
  return databaseConnection.db;
}

export async function withOidcProvider<T>(fn: (runtime: OidcRuntime) => Promise<T>): Promise<T> {
  return fn(getOidcRuntime());
}

export async function withIdentityRuntime<T>(
  fn: (runtime: OidcRuntime & { identity: IdentityService }) => Promise<T>
): Promise<T> {
  const { oidc, config } = getOidcRuntime();
  const db = getDatabase();
  return fn({
    oidc,
    config,
    identity: new IdentityService(new IdentityRepository(db), new UserSessionRepository(db), config)
  });
}

/** 身份与租户应用服务共享已初始化的数据库，不向 Route Handler 暴露裸数据库连接。 */
export async function withTenantRuntime<T>(
  fn: (runtime: OidcRuntime & { identity: IdentityService; tenants: TenantRepository }) => Promise<T>
): Promise<T> {
  const { oidc, config } = getOidcRuntime();
  const db = getDatabase();
  return fn({
    oidc,
    config,
    identity: new IdentityService(new IdentityRepository(db), new UserSessionRepository(db), config),
    tenants: new TenantRepository(db)
  });
}


/** Web 连接模块共享数据库池与安全 Connector；连接测试不得自行调用 fetch/HTTP SDK。 */
export async function withConnectionRuntime<T>(
  fn: (runtime: { identity: IdentityService; connections: ConnectionService }) => Promise<T>
): Promise<T> {
  const { config } = getOidcRuntime();
  const db = getDatabase();
  const tenants = new TenantRepository(db);
  secureConnector ??= new SecureHttpConnector();
  return fn({
    identity: new IdentityService(new IdentityRepository(db), new UserSessionRepository(db), config),
    connections: new ConnectionService(db, tenants, secureConnector)
  });
}

/** Web 外部 API 的工具测试：可信 TenantContext 只从会话与成员关系构造。 */
export async function resolveTenantContextForSession(
  session: PlatformSession,
  tenantId: string, requestId: string
) {
  const { context } = await new TenantService(new TenantRepository(getDatabase()))
    .authorize(session, tenantId, requestId);
  return context;
}

let credentialRuntime: Promise<CredentialService> | undefined;

/** 业务凭证服务；只向 Route Handler 暴露应用服务，KMS/Connector 留在组合根。 */
function getCredentialService(): Promise<CredentialService> {
  credentialRuntime ??= (async () => {
    const db = getDatabase();
    secureConnector ??= new SecureHttpConnector({ timeoutMs: 60_000 });
    return new CredentialService(
      db, new TenantRepository(db), await createConfiguredKeyEncryption(),
      new ConnectorCredentialValidator(secureConnector)
    );
  })().catch((error: unknown) => {
    // KMS 初始化失败不缓存，下一次请求重试；成功前所有凭证操作 fail-closed。
    credentialRuntime = undefined;
    throw error;
  });
  return credentialRuntime;
}

export async function withCredentialRuntime<T>(
  fn: (runtime: { identity: IdentityService; credentials: CredentialService }) => Promise<T>
): Promise<T> {
  const { config } = getOidcRuntime();
  const db = getDatabase();
  return fn({
    identity: new IdentityService(new IdentityRepository(db), new UserSessionRepository(db), config),
    credentials: await getCredentialService()
  });
}

let toolExecutionRuntime: Promise<ToolExecutionService> | undefined;

/**
 * 统一工具执行运行时。
 *
 * MCP Server 内部 API、Web Runtime 和 Worker 共享同一个应用服务与安全 Connector，
 * 不允许各自实现凭证解析或直接访问业务 Base URL。确认策略默认拒绝，只有具备
 * 服务端确认记录的入口才能注入更强的 ConfirmationVerifier。
 */
function getToolExecutionService(): Promise<ToolExecutionService> {
  toolExecutionRuntime ??= (async () => {
    const db = getDatabase();
    secureConnector ??= new SecureHttpConnector();
    const keyEncryption = await createConfiguredKeyEncryption();
    const credentials = new CredentialService(
      db, new TenantRepository(db), keyEncryption, new ConnectorCredentialValidator(secureConnector)
    );
    const confirmationStore = new DatabaseToolConfirmationStore(db);
    const trademarkConnector = new SecureHttpConnector({
      timeoutMs: 60_000,
      maxRequestBytes: 10_485_760,
      maxResponseBytes: 1_048_576,
      maxConcurrency: 2,
      maxQueuedRequests: 10,
      requestsPerMinute: 10
    });
    const trademarkAdapter = new TrademarkImportAdapter(trademarkConnector);
    return new ToolExecutionService({
      authorizer: new DatabaseToolExecutionAuthorizer(db),
      catalog: new DatabaseToolExecutionCatalog(db),
      credentials,
      engine: new TrademarkToolExecutionEngine(
        new RestToolExecutionEngine(secureConnector),
        trademarkAdapter,
        async () => new FileService(db, new TenantRepository(db), await getObjectStorage())
      ),
      confirmation: confirmationStore,
      confirmationIssuer: confirmationStore,
      audit: new DatabaseToolExecutionAuditWriter(db)
    });
  })().catch((error: unknown) => {
    // 初始化失败（如 OpenBao 暂时不可用）不缓存失败结果，下一次请求可重新尝试；
    // 在成功初始化前执行入口始终 fail-closed。
    toolExecutionRuntime = undefined;
    throw error;
  });
  return toolExecutionRuntime;
}

export async function withToolExecutionRuntime<T>(
  fn: (runtime: { toolExecution: ToolExecutionService }) => Promise<T>
): Promise<T> {
  return fn({ toolExecution: await getToolExecutionService() });
}

let providerRuntime: Promise<{
  runtime: ProviderRuntimeService;
  configs: ProviderConfigService;
  credentials: ProviderCredentialService;
}> | undefined;

/**
 * Provider/BYOK 运行时。
 *
 * Runtime 通过 ProviderRuntimeService 获取短时 Key 和适配器；管理端通过
 * ProviderConfigService 维护配置。两者共享同一 KMS 和凭证服务，MCP Server
 * 不进入该依赖图。
 */
function getProviderRuntime() {
  providerRuntime ??= (async () => {
    const db = getDatabase();
    const tenants = new TenantRepository(db);
    const keyEncryption = await createConfiguredKeyEncryption();
    const credentials = new ProviderCredentialService(
      db, tenants, keyEncryption, new ProviderCredentialValidator()
    );
    return {
      runtime: new ProviderRuntimeService(credentials),
      configs: new ProviderConfigService(db, tenants),
      credentials
    };
  })().catch((error: unknown) => {
    // 初始化失败不缓存，允许 KMS 恢复后重试；成功前所有调用 fail-closed。
    providerRuntime = undefined;
    throw error;
  });
  return providerRuntime;
}

export async function withProviderRuntime<T>(
  fn: (runtime: {
    runtime: ProviderRuntimeService;
    configs: ProviderConfigService;
    credentials: ProviderCredentialService;
  }) => Promise<T>
): Promise<T> {
  return fn(await getProviderRuntime());
}

let skillRuntime: { service: SkillService; catalog: SkillRuntimeCatalog } | undefined;

/**
 * Skill 管理与 SaaS 运行时目录。
 *
 * 管理端按平台/租户作用域读写版本；运行时只读取已发布版本。MCP Server 的
 * filesystem Skills 加载路径保持不变，避免破坏现有商标 Skill。
 */
function getSkillRuntime(): { service: SkillService; catalog: SkillRuntimeCatalog } {
  if (!skillRuntime) {
    const db = getDatabase();
    const tenants = new TenantRepository(db);
    skillRuntime = {
      service: new SkillService(db, tenants, new PlatformAdminRepository(db)),
      catalog: new SkillRuntimeCatalog(db, tenants)
    };
  }
  return skillRuntime;
}

export async function withSkillRuntime<T>(
  fn: (runtime: { service: SkillService; catalog: SkillRuntimeCatalog }) => Promise<T>
): Promise<T> {
  return fn(getSkillRuntime());
}

let openApiImportRuntime: OpenApiImportService | undefined;

/**
 * OpenAPI 导入运行时；远程文档只经安全 Connector 拉取。
 * 导入结果仅为 Draft，调用方必须通过 Tool Registry 审核后发布。
 */
function getOpenApiImportRuntime(): OpenApiImportService {
  if (!openApiImportRuntime) {
    const db = getDatabase();
    secureConnector ??= new SecureHttpConnector();
    openApiImportRuntime = new OpenApiImportService(
      secureConnector, new DatabaseOpenApiImportAuthorizer(db)
    );
  }
  return openApiImportRuntime;
}

export async function withOpenApiImportRuntime<T>(
  fn: (runtime: { openapi: OpenApiImportService }) => Promise<T>
): Promise<T> {
  return fn({ openapi: getOpenApiImportRuntime() });
}

/** BE-09：异步导入 API 与 Worker 内部处理共享同一 Job Service。 */
export async function withOpenApiImportJobRuntime<T>(
  fn: (runtime: { imports: OpenApiImportJobService }) => Promise<T>
): Promise<T> {
  const db = getDatabase();
  return fn({
    imports: new OpenApiImportJobService(db, new TenantRepository(db), getOpenApiImportRuntime())
  });
}

let internalAuthenticator: InternalServiceAuthenticator | undefined;

/** 内部 MCP API 服务身份验证；缺少或过短密钥时 fail-closed。 */
export function getInternalServiceAuthenticator(): InternalServiceAuthenticator {
  if (!internalAuthenticator) {
    const secret = process.env.INTERNAL_SERVICE_SECRET;
    if (!secret) throw new Error("缺少 INTERNAL_SERVICE_SECRET");
    internalAuthenticator = new InternalServiceAuthenticator({
      secret,
      audience: process.env.INTERNAL_SERVICE_AUDIENCE?.trim() || "mcp-web-internal",
      issuer: process.env.INTERNAL_SERVICE_ISSUER?.trim() || "mcp-server",
      ttlSeconds: Number(process.env.INTERNAL_SERVICE_TOKEN_TTL_SECONDS ?? "60"),
      replayStore: getInternalReplayProtectionStore()
    });
  }
  return internalAuthenticator;
}

/** 内部 MCP 路由复核授权与 Scope；DB 连接不离开服务端组合根。 */
export async function assertInternalMcpAuthorization(
  claims: InternalServiceClaims,
  scope: "tools:read" | "tools:call"
): Promise<void> {
  await assertMcpAuthorization(getDatabase(), claims, scope);
}

/** 读取 MCP 授权当前状态；供内部 introspect 使用。 */
export async function findInternalMcpAuthorization(
  claims: InternalServiceClaims,
  authorizationId: string
) {
  return withTenantContext(getDatabase(), claims.tenantId, (tx) =>
    new McpAuthorizationRepository(tx, claims.tenantId)
      .findActiveAuthorization(authorizationId, claims.userId));
}

let objectStorage: ObjectStorage | undefined;

/** 文件模块按需加载对象存储 SDK；配置缺失或生产使用本地存储时 fail-closed。 */
async function getObjectStorage(): Promise<ObjectStorage> {
  if (!objectStorage) {
    const { createObjectStorage, parseStorageConfig } = await import("@mcp/storage");
    const config = parseStorageConfig();
    if (config.provider === "local" && process.env.NODE_ENV === "production") {
      throw new Error("生产环境不允许使用本地对象存储");
    }
    objectStorage = createObjectStorage(config);
  }
  return objectStorage;
}

export async function withFileRuntime<T>(fn: (runtime: { files: FileService }) => Promise<T>): Promise<T> {
  const db = getDatabase();
  return fn({ files: new FileService(db, new TenantRepository(db), await getObjectStorage()) });
}

/** API-03：审计与用量读取共享数据库池，授权由各自服务重新校验。 */
export async function withAuditRuntime<T>(fn: (runtime: { audit: AuditService }) => Promise<T>): Promise<T> {
  const db = getDatabase();
  return fn({ audit: new AuditService(db, new TenantRepository(db)) });
}

export async function withUsageRuntime<T>(fn: (runtime: { usage: UsageService }) => Promise<T>): Promise<T> {
  const db = getDatabase();
  return fn({ usage: new UsageService(db, new TenantRepository(db)) });
}

/** MCP OAuth 授权记录管理；撤销状态由在线 introspection 实时读取。 */
export async function withMcpAuthorizationRuntime<T>(
  fn: (runtime: { authorizations: McpAuthorizationService }) => Promise<T>
): Promise<T> {
  return fn({ authorizations: new McpAuthorizationService(getDatabase()) });
}

/** API-02/03：工具注册表应用服务。 */
export async function withToolRegistryRuntime<T>(
  fn: (runtime: { registry: ToolRegistryService }) => Promise<T>
): Promise<T> {
  const db = getDatabase();
  const tenants = new TenantRepository(db);
  return fn({ registry: new ToolRegistryService(db, tenants, new PlatformAdminRepository(db)) });
}

/** Worker 内部任务执行的可信快照；身份、执行尝试和业务参数均从数据库重建。 */
export async function loadWorkerTaskForExecution(
  tenantId: string, taskId: string, userId: string, workerId: string
) {
  return withTenantContext(getDatabase(), tenantId, async (tx) => {
    const tasks = new TaskRepository(tx, tenantId);
    const [task] = await tasks.getById(taskId);
    if (!task || task.status !== "running" || task.createdBy !== userId) {
      throw Object.assign(new Error("Worker task is not active for this identity"), {
        code: "TASK_NOT_EXECUTABLE", status: 409
      });
    }
    if (task.expiresAt && task.expiresAt <= new Date()) {
      throw Object.assign(new Error("Worker task has expired"), { code: "TASK_EXPIRED", status: 409 });
    }
    const [attempt] = await tasks.listAttempts(taskId);
    if (!attempt || attempt.status !== "running" || attempt.workerId !== workerId) {
      throw Object.assign(new Error("Worker does not own the running task attempt"), {
        code: "TASK_ATTEMPT_NOT_OWNED", status: 403
      });
    }
    const tools = new ToolRepository(tx, tenantId);
    const [tenantTool] = await tools.getTenantTool(task.toolId);
    let selectedTool = tenantTool;
    if (!selectedTool) {
      const [platformTool] = await tools.getPlatformTool(task.toolId);
      selectedTool = platformTool;
    }
    if (!selectedTool || selectedTool.status !== "published") {
      throw Object.assign(new Error("Task tool is no longer published"), {
        code: "TASK_TOOL_NOT_PUBLISHED", status: 409
      });
    }
    const [published] = await tools.findVisibleByName(selectedTool.namespace, selectedTool.externalName);
    if (!published || published.id !== task.toolId || published.versionId !== task.toolVersionId) {
      throw Object.assign(new Error("Task tool version is no longer current"), {
        code: "TASK_TOOL_VERSION_CHANGED", status: 409
      });
    }
    if (task.connectionId && task.connectionId !== published.connectionId) {
      throw Object.assign(new Error("Task connection does not match the published tool"), {
        code: "TASK_CONNECTION_MISMATCH", status: 409
      });
    }
    const executionConfig = published.executionConfig;
    const method = executionConfig !== null && typeof executionConfig === "object" &&
      !Array.isArray(executionConfig) && "method" in executionConfig &&
      typeof executionConfig.method === "string" ? executionConfig.method.toUpperCase() : "";
    if (!method) {
      throw Object.assign(new Error("Published tool execution method is invalid"), {
        code: "TASK_TOOL_EXECUTION_CONFIG_INVALID", status: 409
      });
    }
    const idempotencyPolicy = published.idempotencyPolicy;
    const idempotencyEnabled = idempotencyPolicy !== null && typeof idempotencyPolicy === "object" &&
      "enabled" in idempotencyPolicy && idempotencyPolicy.enabled === true;
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && !idempotencyEnabled) {
      throw Object.assign(new Error("Async write tools require an enabled idempotency policy"), {
        code: "TASK_TOOL_IDEMPOTENCY_REQUIRED", status: 409
      });
    }
    if (!task.input || typeof task.input !== "object" || Array.isArray(task.input)) {
      throw Object.assign(new Error("Task input is invalid"), { code: "TASK_INPUT_INVALID", status: 400 });
    }
    return {
      taskId: task.id,
      toolName: `${published.namespace}.${published.externalName}`,
      input: task.input as Record<string, unknown>
    };
  });
}

/** API-02/03：任务应用服务。 */
export async function withTaskRuntime<T>(
  fn: (runtime: { tasks: TaskService }) => Promise<T>
): Promise<T> {
  const db = getDatabase();
  return fn({ tasks: new TaskService(db, new TenantRepository(db)) });
}
