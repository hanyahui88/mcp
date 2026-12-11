# MCP Server 使用与开发指南

## 服务边界

MCP Server 位于 `apps/mcp-server`，使用 Express 5 和官方 MCP SDK，独立运行并通过 Streamable HTTP 暴露协议。现有模型无关 Runtime、Provider 和 Runtime 侧 Skills 加载器暂存于根目录 `src/runtime`、`src/providers`、`src/skills/runtime.ts`，不在 INF-02 中重写。Runtime 通过 MCP Client 连接 MCP Server；MCP Server 不读取模型 Provider API Key。Skill 文档继续放在根目录 `skills/`。

## HTTP 端点

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/mcp` | MCP Streamable HTTP 协议入口 |
| GET | `/health` | 兼容旧版健康检查路径 |
| GET | `/health/live` | 存活探针：进程可响应 |
| GET | `/health/ready` | 就绪探针：本地文件存储和 Token 存储初始化完成 |
| POST | `/api/files` | multipart/form-data 的 `file` 字段上传文件 |
| GET | `/auth` | 本机商标仓库授权页面，仅 loopback 访问 |
| POST | `/api/auth/token` | 保存本机 Token，仅 loopback 且校验 Origin |
| GET | `/api/auth/status` | 查询本机授权状态 |
| POST | `/api/auth/logout` | 清除本机授权，仅 loopback 且校验 Origin |

文件默认最大 20 MiB、有效期 2 小时；服务重启时上传目录中的文件会保留，不会被初始化流程删除，但内存中的 fileId 索引会丢失，因此旧 fileId 失效，旧文件暂时无法通过 API 获取。当前清理器只删除本进程登记且已过期的文件，不自动扫描/删除孤立文件；在元数据持久化与受控保留策略完成前，请勿把该目录当作长期文件仓库，并监控磁盘占用。Token 保存在服务端本机数据目录，不通过工具参数、Prompt 或模型上下文传递。公网监听时授权页面和写入/清除接口保持禁用。

## MCP 能力

### Tools
- `ping`：检查服务是否正常运行。
- `import_trademark_excel`：接收上传文件的 `fileId` 和导入类型；实际导入前通过 Elicitation 请求用户明确确认，用户拒绝或取消时不得调用商标仓库接口。

### Resources
- `trademark://import-guide`：商标 Excel 上传和导入流程说明。

### Prompts
- `trademark_excel_import`：引导用户按上传、取得 fileId、确认和导入的顺序完成工作流。

### Skills
- `trademark-import`：位于 `skills/trademark-import/SKILL.md`，由官方 MCP Skills 扩展加载。

## 环境配置

配置来自仓库根目录 `.env`，示例见 `.env.example`。共享基础配置包括 `NODE_ENV`、`LOG_LEVEL`、`REQUEST_ID_HEADER`；MCP Server 业务配置包括 `HOST`、`PORT`、`ALLOWED_HOSTS`、`WAREHOUSE_API_*`、`WAREHOUSE_IMPORT_*` 和 `UPLOAD_*`。配置由 `@mcp/config` 的 Zod Schema 在启动时校验，端口、超时、文件大小和 TTL 必须为正安全整数；无效配置会阻止服务启动，错误消息不会回显变量值。Runtime 的 `MCP_SERVER_URL`、`MCP_BEARER_TOKEN`、`MODEL_PROVIDER` 及 Provider API Key 只供独立 Runtime 使用；MCP Server 不读取模型密钥。不得提交真实 Token 或 API Key。

## 本地运行

```bash
bun install --frozen-lockfile
bun run dev
```

生产构建和启动：

```bash
bun run build:mcp-server
bun run start
```

完整 Workspace 构建、回归测试和依赖审计：

```bash
bun run build
bun run test
bun audit
```

默认监听 `127.0.0.1:8081`，MCP 地址为 `http://127.0.0.1:8081/mcp`。\n\n## 请求追踪、日志与错误

- Web、MCP Server、Worker 共用 `@mcp/observability`。
- 结构化日志使用 **Pino**，输出 JSON Lines，包含 timestamp、level、service、environment、requestId 和当前 Trace 的 traceId/spanId。
- 日志级别支持 trace/debug/info/warn/error/fatal，由 `LOG_LEVEL` 控制，默认 info。
- 敏感字段先递归脱敏，再由 Pino redact 二次保护；Authorization、Cookie、Token、Secret、Password、API Key、Credential、密文以及请求/响应正文不得写入日志。
- 分布式追踪使用 **OpenTelemetry SDK** 和 W3C Trace Context。HTTP 入口创建 Server Span，校验并提取外部 `traceparent`，向下游传递当前 Span 的 `traceparent` 与 `x-request-id`。
- 配置 `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` 或 `OTEL_EXPORTER_OTLP_ENDPOINT` 后，通过 OTLP/HTTP 导出 Trace；可选使用 `OTEL_EXPORTER_OTLP_TRACES_HEADERS` 或 `OTEL_EXPORTER_OTLP_HEADERS` 配置 Collector 认证 Header。未配置 Collector 时服务仍可启动。
- API 错误使用统一 `code`、`message`、`requestId`；内部异常统一返回 `INTERNAL_ERROR`，不返回堆栈、内部路径或上游原始错误正文。
## 兼容性约束

迁移必须保持既有 HTTP 路径、MCP Tools、Resources、Prompts、Skills、Elicitation、文件上传、商标导入和 Runtime 行为。INF-02 不实现 PostgreSQL/Drizzle、Redis/BullMQ、OIDC/OAuth、租户、凭证管理或统一工具执行服务。后续修改协议能力、端点、工具参数或 Skills 时，必须同步更新本指南和自动化测试。

## PostgreSQL / Drizzle 数据访问边界（DB-01）

- PostgreSQL 是 SaaS 业务主数据源；Drizzle Schema、迁移和连接层集中在 `packages/database`。
- 连接驱动使用 `postgres.js`，连接池参数由 `DATABASE_URL`、`DB_POOL_MAX`、`DB_IDLE_TIMEOUT_SECONDS`、`DB_CONNECT_TIMEOUT_SECONDS` 和 `DB_MAX_LIFETIME_SECONDS` 控制。
- Web / Worker 等可信服务端可按最小权限使用数据库连接包；MCP Server 是协议网关，不得直接访问 PostgreSQL、Redis、KMS 或业务凭证。
- 迁移使用 Drizzle 版本化迁移目录 `packages/database/migrations`；只能追加迁移，不得修改已提交历史迁移。
- 禁止任何物理外键。不得在 Drizzle Schema 中使用 `references()` / `foreignKey()`，SQL 迁移不得包含 `REFERENCES` 或 `FOREIGN KEY`。
- DB-01 只建立数据库连接、迁移执行与测试基础，不创建身份、租户或其他业务表；业务 Schema 从 DB-02 开始。

## 核心身份与租户数据模型（DB-02）

身份与租户 Schema 位于 `packages/database/src/schema/identity.ts`，由 `packages/database/src/schema/index.ts` 汇总，并通过 Drizzle 连接层加载。

| 表 | 用途 | 关键约束 |
|---|---|---|
| `users` | 平台用户主体 | UUID 主键；状态为 active / suspended / deleted |
| `external_identities` | OIDC 外部身份映射 | `(issuer, subject)` 全局唯一；`user_id` 为逻辑引用；邮箱快照不参与身份匹配 |
| `tenants` | 租户 | slug 全局唯一且小写；支持软删除 |
| `tenant_members` | 用户与租户成员关系 | `(tenant_id, user_id)` 唯一；角色 owner / admin / member |
| `tenant_invitations` | 租户邀请 | 仅保存 Token 哈希；同租户同邮箱最多一条未接受且未撤销邀请 |

数据库表之间禁止物理外键，所有 UUID 关联均由应用服务校验记录存在、租户边界和操作者权限；多表写入在同一事务中完成。每张表及每个字段均由迁移添加中文 PostgreSQL COMMENT，CI 集成测试从系统目录检查注释覆盖率并检查无物理外键。

邀请邮箱在写入前必须 trim 并转为小写。待处理邀请使用部分唯一索引；过期但尚未接受/撤销的邀请仍占用唯一位置，重新邀请前应用服务必须在事务内先将旧邀请标记为 revoked，再创建新邀请。邀请 Token 只向邀请链接交付一次，数据库只存安全哈希。成员 Owner 数量、最后一个 Owner 不可移除等跨行规则由后续租户应用服务通过事务和行锁实现。

DB-02 只交付数据模型和迁移，不代表 OIDC 登录、租户切换、成员管理或邀请 HTTP API 已实现。


## PostgreSQL 租户隔离与事务上下文（DB-03）

- 迁移 `0002_tenant_rls.sql` 为 `tenants`、`tenant_members`、`tenant_invitations` 启用并强制 RLS；无 TenantContext 时默认拒绝读取和写入。平台级 `users`、`external_identities` 不按租户隔离。
- 租户选择前通过 `withUserContext(database, userId, callback)` 仅读取当前用户自己的成员关系；服务端完成成员资格校验后，再通过 `withTenantContext(database, tenantId, callback)` 执行租户业务查询。该包装器开启事务，使用参数化 `set_config('app.current_tenant_id', tenantId, true)` 设置事务级上下文；提交、回滚或异常后自动清理，禁止使用连接级 `SET`。
- `tenantId` 必须来自服务端已验证的身份和成员关系，不得来自请求体、URL 参数或模型输入。RLS 是纵深防御，不是身份认证；自定义 PostgreSQL GUC 可由具备 SQL 执行能力的角色设置，因此必须防止 SQL 注入。
- 生产运行时数据库角色必须独立于迁移角色，使用非 SUPERUSER、非 BYPASSRLS 权限，且不得拥有受保护业务表；不要使用数据库管理员账号运行 Web 或 Worker。
- 无物理外键完整性由事务内 `assertUserExists`、`assertTenantExists`、`assertTenantMemberExists` 和受控维护巡检 `inspectIdentityTenantIntegrity` 配合保障。孤儿巡检需要维护角色；普通应用角色执行时应失败，而不是返回受 RLS 隐藏后的不完整结果。
- 集成测试使用无 SUPERUSER / 无 BYPASSRLS 的临时应用角色，覆盖缺失上下文、跨租户读取/写入、事务回滚、连接池复用、双连接并发和孤儿引用巡检权限。


## SaaS 核心 Schema 与 Repository（DB-04）

- DB-04 第一批新增业务连接、连接凭证、用户凭证绑定、模型 Provider 配置/凭证、工具/版本/发布、MCP OAuth 客户端和授权记录。
- 租户查询必须通过 `withTenantContext` 获取事务句柄，再构造 `BusinessConnectionRepository(transaction, tenantId)` 或 `ToolRepository(transaction, tenantId)`；Repository 会再次附加 tenant 条件，RLS 作为第二道隔离。
- Repository 不接受请求体中的 tenantId；租户标识来自已认证并完成成员授权的服务端上下文。
- 业务 Token 和 Provider Key 只允许以密文及 KMS 元数据入库；数据库仓储不负责解密、凭证选择或网络请求。
- 平台公共 Tool / MCP Client 只允许租户授权路径读取；平台级写入由受控维护角色完成。
- 业务连接 Base URL 只能由管理员配置，保存和执行时均须执行 SSRF 校验；模型参数不得指定 Base URL。
- 第一批是 DB-04 的基础模型；任务、文件、幂等、Outbox、审计、用量和配额已在第二批 Schema 与 Repository 中补齐。


## DB-04 第二批数据仓储

DB-04 现已覆盖任务、任务尝试、文件元数据、幂等记录、事务 Outbox、不可变审计、用量流水和配额策略。

- Task / Attempt：每次重试单独创建 Task Attempt；任务输入输出和错误摘要禁止包含凭证明文。
- File：数据库只记录对象元数据；实际文件上传/下载/删除由 OSS、S3 或 R2 Storage Adapter 执行，不能把对象 Key 当公开 URL。
- Idempotency：租户 + scope + key 唯一；相同 key 的请求必须先比较 requestHash，不能把不同请求当作同一次操作。
- Outbox：在业务事务中追加事件；Worker 通过状态迁移领取/发布/失败，必须实现租约恢复、退避、死信和消费者幂等。
- Audit：只允许追加和读取；普通应用角色没有 UPDATE / DELETE 策略；metadata 必须先脱敏。
- Usage / Quota：用量记录是追加事实；配额策略 Repository 不替代并发安全的额度预占与扣减服务。

以上 Repository 均要求在 `withTenantContext` 的事务回调中创建和使用。Repository 负责租户条件与基础逻辑引用校验；业务权限、额度原子性、文件对象生命周期和外部网络操作仍由上层应用服务负责。


## 文件存储启动与清理安全约束

- MCP Server 启动时，`FileStorage.initialize()` 只创建上传目录；不会删除目录中的普通文件或子目录。
- 进程内文件元数据在重启后丢失，旧 fileId 不可恢复；遗留文件保留为孤立文件，不能仅因当前进程没有索引就认定其已过期。
- 定时清理只处理当前进程 Map 中登记且过期的文件。持久化文件索引和孤立文件审批清理机制尚未完成前，不得增加启动目录扫描删除逻辑。


## 领域核心与跨应用契约（BE-01）

- `@mcp/core` 只包含框架无关的领域类型、领域错误和 Ports；不得依赖 Next.js、Express、MCP SDK、Drizzle、PostgreSQL、Redis、BullMQ 或云厂商 SDK。
- `TenantContext` 由已完成身份认证、OAuth 授权和租户成员关系校验的可信服务端边界创建。领域工厂只验证结构、Issuer URL、Scope、请求 ID 和有效期，不执行 OIDC/OAuth 签名验证；未经认证的 HTTP/模型输入不得直接传给该工厂。
- TenantContext 使用 `issuer + platformSubject` 表达 OIDC 的 `issuer + subject` 唯一身份映射；`expiresAt` 使用 Unix epoch 毫秒，调用应用服务前必须检查上下文未过期。
- `@mcp/contracts` 使用 Zod 提供跨进程 DTO Schema。TenantContext DTO 的 `expiresAt` 使用 ISO 8601 字符串；传输层负责与领域时间戳转换。
- `ToolExecutionCommandSchema` 对顶层字段采用 strict 校验，并拒绝调用方在工具参数中提交 `tenantId`、`userId`、`clientId`、`authorizationId`、`credentialId`、`providerCredentialId`、`connectionId`、`baseUrl`、`Authorization` 和 `Cookie`。
- `ToolExecutionService` 是统一执行应用服务的 Port。MCP Server、Web Runtime 和 Worker 传入可信 TenantContext 与业务工具命令；本阶段只定义接口，不实现授权、凭证解析、Connector、审计或实际执行逻辑。
- 领域错误不携带 HTTP 状态或框架对象；由外层应用/传输适配器映射到 `@mcp/contracts` 的稳定错误响应。
- BE-01 自动化测试覆盖 TenantContext 格式/过期、工具调用契约、保留字段拒绝和 core 依赖边界。


## BE-02 Web OIDC 身份接入

Web 登录入口位于 `/api/auth/login`，回调为 `/api/auth/callback`，会话查询为 `/api/auth/session`，登出为 `POST /api/auth/logout`。OIDC 使用 Authorization Code + PKCE S256；ID Token 必须验证 Discovery issuer、RS256 JWKS 签名、Audience、azp、Nonce 和有效期。平台身份只使用 `issuer + subject` 映射；Email 不参与账户关联。Session 使用随机不透明 Cookie，数据库只保存 SHA-256 哈希并支持即时撤销。Provider 环境变量与本地配置见 `apps/web/README.md`。当前通用 Adapter 和 Mock 测试不代表任何生产 Provider 已获批准或完成真实联调。


## 业务凭证安全（BE-05）

业务连接凭证由 `apps/web/src/modules/credentials` 管理，数据库仅保存 AES-256-GCM 密文、Nonce、Tag、加密 DEK、KMS Key ID、Key Version 和算法版本。

- 每条凭证使用独立随机 DEK；DEK 通过 `KeyEncryptionPort` 包装，生产环境必须注入独立于 PostgreSQL 的 KMS/Secret Manager 实现。支持只重新包装 DEK 的 KMS 主密钥轮换，保留密文正文不变，并审计旧/新 Key Version；轮换期间必须保留旧 KMS Key 可解包，直至全部记录迁移完成。
- AES-GCM AAD 绑定 tenantId、connectionId、credentialId、凭证范围和 ownerUserId。跨租户、跨连接、跨用户替换密文或篡改密文都会导致解密失败。
- `LocalDevelopmentKeyEncryption` 仅供 development/test 使用，构造时拒绝 `NODE_ENV=production`。它不是生产 KMS，也没有生产环境变量回退路径。
- `CredentialService.setCredential` 与 `ProviderCredentialService.setCredential` 分别管理业务 Token 和模型 Provider BYOK Key；新凭证验证成功后才原子替换旧凭证。业务个人凭证切换与 `user_credential_bindings` 在同一租户事务中完成。
- 个人凭证优先。只有个人凭证记录完全不存在且连接策略为 `user_then_tenant_shared` 时才允许使用租户共享凭证。个人凭证为 invalid / expired / revoked / pending、绑定缺失、解密失败或 KMS 不可用时均拒绝执行，不回退共享凭证。
- `withResolvedCredential`（业务连接和模型 Provider）只向受信任服务端回调提供短时 Buffer，并在回调结束后清零；普通 API 不应序列化 Repository 密文字段，也不得返回明文。
- 凭证创建/替换、撤销、KMS Key 轮换和验证失败写入租户审计日志；审计 metadata 只包含连接/Provider 配置 ID、范围、上游状态码和密钥版本，不包含 Token、API Key、密文或请求正文。
- `ConnectorCredentialValidator` 将 Bearer、API Key、Basic、受限 Custom Header 转换为可信认证上下文，并通过 SEC-01 Connector 发起无副作用 HEAD 探测；不得直接使用 fetch/axios 绕过 Connector。OAuth2 access token 按 Bearer 形式传入。模型 Provider 凭证使用 Provider 专属 `ProviderCredentialValidationPort`，由对应 Provider Adapter 验证。

自动化覆盖：`tests/be-05-credentials.test.ts` 验证加解密、AAD 绑定、篡改检测、KMS 故障关闭、本地适配器生产禁用，以及个人/共享凭证回退矩阵。


## BE-05 生产凭证加密：OpenBao Transit

SaaS Web/Worker 的业务 Token 和 Provider Key 使用信封加密。专用配置模板为 deploy/env/web-worker.env.example；这些变量只注入可信 Web/Worker 进程，绝不能注入 MCP Server。生产配置必须设置：

- CREDENTIAL_ENCRYPTION_PROVIDER=openbao-transit
- OPENBAO_ADDR=https://...（生产强制 HTTPS）
- OPENBAO_TOKEN（由部署 Secret Manager 注入，不提交仓库）
- OPENBAO_TRANSIT_MOUNT=transit
- OPENBAO_TRANSIT_KEY=mcp-credentials
- OPENBAO_TIMEOUT_MS=5000
- 可选 OPENBAO_NAMESPACE

OpenBao Transit 需预先启用，并创建专用 aes256-gcm96 Key。根目录 .env.example 是 MCP Server 环境模板，不包含 OpenBao Token。Key 必须支持加密和解密，关闭导出、明文备份和删除；保留历史 Key Version 的解密能力。应用启动/首次装配时检查 OpenBao 未封存且 Key 配置符合安全要求。应用 Token 仅授予指定 Key 的 encrypt、decrypt、rewrap 和读取 Key 元数据权限；Rotate 权限应由单独运维身份持有，不授予普通应用 Token。

应用只把每条凭证的随机 DEK 交给 Transit 包装；凭证正文始终由应用 AES-256-GCM 加密。Transit ciphertext、Key ID 和 Key Version 与凭证密文元数据一起存储。Transit ciphertext 版本前缀必须与数据库 key_version 一致；关联数据绑定 tenantId、connectionId、credentialId、scope 和 ownerUserId。

轮换步骤：运维身份执行 Transit Key Rotate；随后通过受控凭证轮换任务对历史 DEK 包装执行 Transit Rewrap；新加密自动使用最新 Key Version，旧版本在迁移完成前必须可解密。所有记录迁移并验证恢复前，不得提高最小解密版本或删除旧版本。未来切换 AWS KMS 通过新增 KeyEncryptionPort Adapter 完成，不改变 CredentialService。

生产配置缺失、Token 权限不足、OpenBao 不可用/封存、TLS 校验失败、Key 元数据不符合要求或密文版本不一致时，凭证读写必须 fail-closed。生产禁止使用 CREDENTIAL_MASTER_KEY_BASE64 或 LocalDevelopmentKeyEncryption 作为回退。


OpenBao 初始化示例（由运维身份执行，应用启动不会自动创建或修改 Key）：

~~~bash
bao secrets enable -path=transit transit
bao write -f transit/keys/mcp-credentials type=aes256-gcm96 derived=false exportable=false allow_plaintext_backup=false deletion_allowed=false
bao policy write mcp-credentials-app deploy/openbao/mcp-credentials-app-policy.hcl
bao policy write mcp-credentials-operator deploy/openbao/mcp-credentials-operator-policy.hcl
~~~

Web/Worker 使用应用策略签发的独立 Token；Rotate 权限仅分配给受控运维身份。若 Transit mount 或 key 名称不同，需同步调整 HCL policy 路径和运行时环境变量。生产部署还应配置 OpenBao TLS、HA/存储备份、Seal/Unseal 恢复、Token TTL/续期与告警。

## BE-07 统一工具执行

- 统一执行应用服务位于 `apps/web/src/modules/tools/execution`，实现 Core 的 `ToolExecutionService` Port；Web Runtime/API、MCP Server 或 Worker 只能将可信服务端 `TenantContext` 交给该服务，不能自行读取凭证或直接请求业务系统。
- 当前 Web 执行入口：`POST /api/v1/tools/execute`。从 HttpOnly `mcp_session` Cookie 获取 Session，从 `mcp_tenant_id` 读取租户选择并实时校验成员关系；请求 Body 严格遵守 `ToolExecutionCommandSchema`。
- `toolName` 使用 `namespace.externalName`。参数只包含业务字段，按已发布版本 JSON Schema 校验；模型不能提供身份、连接、凭证、Base URL、Method、Path、URL 或受保护 Header。
- 执行时重新读取当前有效发布版本和连接配置。连接必须属于当前租户且为 active；REST/OpenAPI 请求由 `RestToolAdapter` 构造并调用 SEC-01 Connector。Adapter 类型当前没有注册业务 handler，执行会 fail-closed 返回 `TOOL_ADAPTER_NOT_REGISTERED`。
- 非 `none` 认证类型通过 `CredentialService.withResolvedCredentialForContext` 解析凭证；只允许短时 Buffer 回调，认证 Header 仅进入 Connector 的可信 auth 参数。个人凭证失效/过期/撤销/绑定缺失或 KMS 解密失败均不回退共享凭证。
- 高风险工具和显式要求确认的工具必须经过三段式确认：`POST /api/v1/tools/confirmations` 创建待确认挑战；用户查看工具名称和参数后，通过 `POST /api/v1/tools/confirmations/{challengeId}/approve` 明确批准；批准接口才签发短时不透明 Token，随后由 `POST /api/v1/tools/execute` 提交并消费。
- 挑战绑定 tenantId、userId、toolId、不可变 toolVersionId 和规范化 argumentsHash；批准时重新读取当前 active publication，版本发生变化则拒绝签发。
- Token 使用 CSPRNG 生成，数据库只保存 SHA-256 摘要；明文仅在批准响应中返回一次，不能写入日志、审计或数据库。有效期五分钟，挑战和 Token 均受强制 RLS 保护。
- 消费时在单个 PostgreSQL 事务中按 tenant/user/token 摘要锁定记录，逐项核对工具、版本、参数摘要和过期时间，再通过状态条件更新为 consumed；并发重放只有一次能成功。缺少 Token、错误绑定、过期、撤销/版本变化或重复消费均 fail-closed。
- 确认挑战和批准接口要求已认证 Web Session、当前租户成员关系及同源 Origin；创建挑战不会签发 Token，只有独立批准请求代表明确用户确认。
- `idempotencyPolicy.enabled=true` 时必须提交幂等键；记录请求摘要、处理状态和完成响应。失败或处理中重复请求拒绝，不自动重试上游写操作。
- 结果只返回脱敏后的成功正文或稳定上游错误码；审计记录执行人、工具版本、耗时和状态，不记录 Token、Header、请求/响应正文。
- Web composition 已通过 `createConfiguredKeyEncryption()` 接入 BE-05 OpenBao Transit 工厂。生产只接受显式 `CREDENTIAL_ENCRYPTION_PROVIDER=openbao-transit` 配置；工厂执行 OpenBao health 与 Transit Key 策略检查，配置缺失、服务封存、权限不足或不可达时 fail-closed，不回退本地密钥。`CREDENTIAL_MASTER_KEY_BASE64` 的 LocalDevelopmentKeyEncryption 仅允许 development/test。
- OpenBao 配置仅注入可信 Web/Worker 进程，绝不能注入 MCP Server。当前 Web ToolExecutionService 已使用配置工厂返回的 KeyEncryptionPort；生产 OpenBao 实例、应用 ACL、TLS、HA/备份和恢复演练仍需部署验收。
- Worker 已新增 `workers/src/tool-execution-runtime.ts`，并新增 `workers/src/tool-execution-consumer.ts` BullMQ consumer 与 `workers/src/tool-execution-worker.ts` 进程入口。任务只接受包含有效 OAuth authorizationId/clientId 的服务端 TenantContext 快照；Worker 恢复上下文前校验有效期和 `tools:call` scope。高风险 confirmationToken 明确禁止进入 Redis 队列，必须走在线确认与执行链路。当前仍需补齐 BullMQ 锁定版本的 Bun lockfile、任务生产/Outbox 接入、主动取消传播和 PostgreSQL/Redis 集成验证。
- MCP OAuth Gateway 已建立：MCP Server 验证 JWT 的 RS256/Issuer/Audience/exp/nbf/Scope/jti/clientId，再用 HMAC-SHA256 调用 Web 内部 `POST /api/internal/mcp/resolve-context`；原始 Bearer Token 不跨服务传输。解析结果包含 OAuth authorizationId/clientId，并在后续 Tool Action 内部请求中绑定。
- Web 仅查找已存在的 issuer+subject 用户映射，并通过 user-context/RLS 复核 OAuth 授权记录的 jti 摘要、Client、Resource、Scope、撤销和过期状态，再实时查询租户成员关系/租户状态生成 TenantContext；tenantId/userId 不由 MCP 客户端提交。
- 内部 HMAC 请求有 60 秒时钟窗口、PostgreSQL 一次性 Nonce 摘要消费和强制 RLS；生产需设置 `MCP_INTERNAL_WEB_API_URL`、`MCP_INTERNAL_API_HMAC_SECRET`（至少 32 字节）、`MCP_AUTH_ISSUER_URL`、`MCP_AUTH_RESOURCE_URL`，内部 URL 必须 HTTPS。授权服务器必须为 Access Token 提供稳定 `jti` 和 `azp` 或 `client_id`，并在 `oauth_authorizations` 中登记该 jti 的 SHA-256 摘要。
- 已注册 `saas_tool_execute`、`saas_tool_request_confirmation`、`saas_tool_approve_confirmation` 三个 SaaS MCP Tools。Handler 只从 `getMcpTenantContext()` 读取请求级 AsyncLocalStorage，不接受模型提供 tenantId/userId/connectionId；通过 HMAC 内部客户端调用 Web `POST /api/internal/mcp/tool-action`，不直连数据库或解密凭证。
- Web Tool Action 每次调用均校验 HMAC、60 秒时间窗口、一次性 PostgreSQL Nonce、OAuth 授权 ID/client 状态/撤销/过期和当前租户成员状态，然后构造新的 TenantContext 并调用共享 `ToolExecutionService` 或 `ToolExecutionConfirmationService`。
- 高风险 Token 由独立批准工具返回一次，随后通过签名内部请求原样传给 Web 执行服务；Web 执行服务仍按 tenant/user/tool/version/argumentsHash 行锁并一次性消费。MCP 层不自行判断确认有效性。
- BullMQ consumer 已接入 Worker runtime composition，但 lockfile 同步、任务生产端/Outbox、主动取消信号传播以及真实 Redis/PostgreSQL 并发集成仍未完成；因此本阶段仍为待验证，不得标记 BE-07 验收完成。

### 异步 SaaS 工具执行

- Web Session 可调用 `POST /api/v1/tasks/tool-execution` 创建异步任务，必须提供 idempotencyKey；任务、幂等记录和 Outbox 事件在同一 PostgreSQL 租户事务提交。
- Outbox Relay 使用独立 `OUTBOX_DATABASE_URL` 账号扫描跨租户 Outbox。该账号只能访问 `outbox_events`，需要 DBA 按最小权限创建；不得复用业务数据库账号。
- Redis/BullMQ 仅接收 taskId 和 tenantId。Worker 再从 PostgreSQL 的租户 RLS 任务行读取 command/context；凭证、Bearer Token 和确认 Token 不会进入队列。
- GET `/api/v1/tasks/{taskId}` 查询创建者任务状态；POST `/api/v1/tasks/{taskId}/cancel` 请求取消。Worker 轮询 PostgreSQL 任务状态并把 AbortSignal 贯穿 Connector；取消无法撤销已完成的上游副作用。
- 异步高风险工具（riskLevel=high 或 confirmationPolicy.required=true）当前 fail-closed，不允许排队；需使用在线 Elicitation/确认 Token 执行。
- ToolAdapterRegistry 已注册 `rest-http`，Adapter 仍通过 SEC-01 Connector 进行 DNS/SSRF/重定向/超时/响应大小约束；未知 adapterKey 拒绝执行。


集成测试环境变量：`BE07_TEST_DATABASE_URL`（已执行 migrations 的隔离 PostgreSQL）、`BE07_TEST_REDIS_URL`（隔离 Redis）、`BE07_UPSTREAM_BASE_URL` 与 `BE07_UPSTREAM_SUCCESS_PATH`；可选配置 `BE07_UPSTREAM_AUTH_FAIL_PATH`、`BE07_UPSTREAM_RATE_LIMIT_PATH`、`BE07_UPSTREAM_TIMEOUT_PATH`、`BE07_UPSTREAM_REDACTION_PATH` 覆盖上游错误与敏感字段脱敏场景。未配置的外部依赖测试会明确 skip，不应将 skip 误报为集成验证通过。

