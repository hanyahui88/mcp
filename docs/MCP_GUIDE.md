# MCP Server 使用与开发指南

## 1. 文档范围

本文说明当前独立 MCP Server 的运行方式、协议能力、配置和安全边界。SaaS Web、数据库、租户、凭证、Tool Registry 与统一工具执行服务的完整设计见 [TECHNICAL-DESIGN.md](./TECHNICAL-DESIGN.md)；任务状态和验收证据见 [DEVELOPMENT-PLAN.md](./DEVELOPMENT-PLAN.md)。

## 2. 服务边界与代码位置

- MCP Server 位于 `apps/mcp-server`，使用 Express 5 和官方 MCP SDK，通过 Streamable HTTP 暴露 MCP 协议。
- SaaS Web 位于 `apps/web`；共享领域、契约、配置、数据库和可观测性能力位于 `packages/*`。
- 现有模型无关 Runtime、Provider 和 Runtime 侧 Skills 加载器仍暂存于根目录 `src/runtime`、`src/providers`、`src/skills/runtime.ts`；业务 Skill 文档位于根目录 `skills/`。
- MCP Server 是协议网关，不负责模型推理，不读取模型 Provider API Key，也不直接访问 SaaS 业务数据库、Redis、对象存储或 OpenBao/KMS。
- 独立本地兼容模式的临时文件存储、Token 存储和旧商标客户端位于 `apps/mcp-server/src`；SaaS 商标导入由 `adapters/trademark`、Web FileService 和统一 ToolExecutionService 承担。

## 3. HTTP 端点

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

独立本地模式文件默认最大 20 MiB、有效期 2 小时。服务重启时上传目录中的文件会保留，但进程内 fileId 索引会丢失，因此旧 fileId 失效，旧文件暂时无法通过 API 获取。清理器只删除当前进程登记且已过期的文件，不自动扫描或删除孤立文件。在元数据持久化与受控保留策略完成前，不应把该目录当作长期文件仓库，并应监控磁盘占用。

SaaS 文件通过 Web `POST /api/v1/files` 上传并写入 `stored_files` 元数据及配置的 ObjectStorage Provider；通用上传上限为 25 MiB，商标 Adapter 单文件上限为 9,000,000 字节。SaaS 商标工具只接收文件 ID，Web 服务端在调用期间读取文件正文，不向 MCP Server 或模型传递文件内容。

Token 保存在服务端本机数据目录，不通过工具参数、Prompt 或模型上下文传递。公网监听时，本机授权页面及 Token 写入/清除接口保持禁用。

## 4. MCP 能力

### Tools

- `ping`：检查服务是否正常运行。
- SaaS 模式：工具列表来自 Web Tool Registry，名称、描述和 JSON Schema 按当前授权用户动态加载；工具调用只转发至 Web ToolExecutionService。商标导入以 `trademark.import_excel` 发布，执行前必须完成一次性用户确认。
- 独立本地兼容模式：保留 `import_trademark_excel`，接收上传文件的 `fileId` 和导入类型，并在实际导入前通过 Elicitation 请求用户明确确认。SaaS 模式不会注册该本地直连工具。

### Resources

- 独立本地兼容模式提供 `trademark://import-guide`；SaaS 模式不发布旧的本地直连导入说明。

### Prompts

- 独立本地兼容模式提供 `trademark_excel_import`；SaaS 模式的业务工作流由 Web Tool Registry 发布。

### Skills

- 独立本地兼容模式：`trademark-import` 从 `skills/trademark-import/SKILL.md` 由官方 MCP Skills 扩展加载。
- SaaS 模式：只从 Web `SkillRuntimeCatalog` 加载已发布的平台/租户 Skills；每个 MCP HTTP 请求绑定当前用户/租户身份，通过签名内部 API 复核 `tools:read`、成员关系和发布状态。`trademark-import` Skill 现可用于 SaaS，工作流调用已发布的 `trademark.import_excel`。
- SaaS Skills 使用 `skill://saas/{name}/SKILL.md`；列表仅返回 frontmatter、SHA-256 和字节长度，正文读取时再次验证摘要与长度。缓存为 private、TTL 0，不跨请求共享租户内容。
- 平台管理员对平台 Skill 的创建、版本追加、发布和禁用写入独立 `platform_audit_logs`；只记录动作、资源标识和内容摘要，不记录 Skill 正文或凭证。
- SaaS 商标文件通过 Web `POST /api/v1/files` 上传，工具只接收 `fileId` 与 `importType`。执行时 Web FileService 重新验证租户成员、文件所有权、Provider、大小和 SHA-256，再经 ObjectStorage Port 读取文件；文件正文不经 MCP 参数或模型上下文传递。独立本地兼容模式继续使用 MCP Server 的 `/api/files` 与 `import_trademark_excel`。

修改 MCP Tools、Resources、Prompts、Skills 或其参数时，必须同步更新协议测试和本文档。

## 5. 环境配置

配置来自仓库根目录 `.env`，示例见 [根目录 .env.example](../.env.example)。

- 共享基础配置包括 `NODE_ENV`、`LOG_LEVEL`、`REQUEST_ID_HEADER`。
- MCP Server 业务配置包括 `HOST`、`PORT`、`ALLOWED_HOSTS`、`WAREHOUSE_API_*`、`WAREHOUSE_IMPORT_*` 和 `UPLOAD_*`。
- 配置由 `@mcp/config` 的 Zod Schema 在启动时校验。端口、超时、文件大小和 TTL 必须为正安全整数；无效配置会阻止服务启动，错误消息不会回显变量值。
- `MCP_SERVER_URL`、`MCP_BEARER_TOKEN`、`MODEL_PROVIDER` 及 Provider API Key 属于独立 Runtime 配置，不是 MCP Server 的模型密钥配置。
- SaaS 模式必须配置 `MCP_WEB_INTERNAL_URL` 与至少 32 字节的 `INTERNAL_SERVICE_SECRET`；生产环境缺少任一配置会拒绝启动。
- `MCP_AUTH_RESOURCE_URL` 必须与 MCP 客户端请求的 Resource Audience 完全一致；统一域名部署使用 `https://mcp.duxijnglab.com/mcp`。
- 统一域名的反向代理应将 `/mcp` 与 `/.well-known/oauth-protected-resource/mcp` 转发到 MCP Server，将 `/internal/v1/mcp/*`（包括 `skills/list`、`skills/read`）和其他 Web 页面/API 转发到 Web；须保留 `Host`、`Authorization`、`X-Request-ID`，并允许 MCP Streamable HTTP 所需的请求方法和流式响应。 Worker 任务执行内部路径 `/internal/v1/tasks/execute` 也必须转发到 Web，且不得对公网开放为无认证接口。
- Auth0 Access Token Action 必须添加 `https://mcp.duxijnglab.com/claims/tenant_id`、`https://mcp.duxijnglab.com/claims/user_id`、`https://mcp.duxijnglab.com/claims/authorization_id` 三个 Namespaced Claims。tenant/user 必须为平台 UUID；authorization 必须指向当前 MCP 授权记录。
- MCP-01 代码已通过 PR #40 合并到 `main`（Merge Commit：`865a6632218c777240e5f2f12ca914c4c4c8f497`），Required CI Gate Run #48934465295 全部通过。该结果代表代码与自动化验收完成，不代表 Auth0 测试租户和第三方 MCP 客户端的生产 E2E 已完成。
- 租户授权记录可通过 `GET /api/v1/oauth-authorizations` 查看，并通过 `POST /api/v1/oauth-authorizations/{authorizationId}/revoke` 撤销。Member 只能查看/撤销本人记录；Owner/Admin 可管理本租户记录。MCP 请求会在线复核该记录，撤销后已签发 Access Token 立即无法继续访问。该操作不等同于 Auth0 Refresh Token Family 撤销。
- 每个 MCP HTTP 请求创建独立 Server 实例；网关先通过 Web 内部 API introspect 当前授权，再按当前租户/用户加载工具快照。`tools/list` 与 `tools/call` 均由 Web 端重新校验成员关系、授权状态和 Scope，调用统一 ToolExecutionService。
- 配置 SaaS 内部 API 后，旧的本机商标 Token 导入工具不再注册。SaaS 租户需在 Tool Registry 发布 `trademark.import_excel`，绑定商标仓库 Business Connection，并通过 Credential 管理凭证。Connection 使用 `custom` 认证时，凭证 JSON 可使用受信任的 `token` Header；明文只在 Credential Resolver 回调内短暂存在。Tool 执行配置中的 `adapter: trademark_import`、`agencyId`、`upstreamUserId`、`path` 均为管理员维护的可信配置，不允许模型提供。独立本地模式仍保留原有工具供开发兼容。
  
  SaaS Tool Registry 的商标导入定义示例（`connectionId` 必须替换为当前租户的真实 Connection UUID；业务身份值由管理员从目标商标仓库确认）：

  ```json
  {
    "namespace": "trademark",
    "internalName": "importTrademarkExcel",
    "externalName": "import_excel",
    "description": "将已上传的商标文件提交给商标仓库导入。",
    "riskLevel": "high",
    "connectionId": "00000000-0000-4000-8000-000000000001",
    "inputSchema": {
      "type": "object",
      "properties": {
        "fileId": { "type": "string", "pattern": "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$" },
        "importType": { "type": "string", "minLength": 1, "maxLength": 100 }
      },
      "required": ["fileId", "importType"],
      "additionalProperties": false
    },
    "executionConfig": {
      "adapter": "trademark_import",
      "method": "POST",
      "path": "/warehouse/warehouse/batchImport",
      "agencyId": "目标商标仓库机构 ID",
      "upstreamUserId": "目标商标仓库用户 ID",
      "fileField": "file",
      "typeField": "type",
      "timeoutMs": 60000
    },
    "responseMapping": null,
    "confirmationPolicy": { "required": true },
    "idempotencyPolicy": { "enabled": false }
  }
  ```

  Connection 的认证类型使用 `custom`，Credential Secret JSON 为 `{"token":"目标仓库 Token"}`。示例中的 `agencyId`/`upstreamUserId` 是租户级静态外部业务身份，Connection 必须配置 `fallbackPolicy: user_then_tenant_shared`，Credential 必须选择 `tenant_shared` scope 并与其匹配；若 user_first 解析到 `personal` scope，Adapter 会拒绝执行。EXT-01 不自动将 SaaS Member 映射到商标仓库用户。Connection timeout 需配置为不超过 60,000 ms；SecureHttpConnector 的安全策略将商标导入请求上限限制为 60 秒，不能沿用本地客户端 600 秒的宽松超时。Adapter 会发送稳定 `Idempotency-Key`，但只有目标仓库明确支持并持久化该 Header 才能真正去重；在真实联调确认前不得将 Tool 标记为幂等，也不得自动重试。若真实仓库导入经常超过 60 秒，应另行设计异步导入/状态查询契约，不能通过绕过 Connector 放宽超时。超时后先核对仓库是否已完成导入，再决定是否重试。

- 不得提交真实 Token、API Key、Cookie 或 OpenBao 凭证。

## 6. 本地运行

安装依赖并启动开发环境：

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

默认监听 `127.0.0.1:8081`，MCP 地址为 `http://127.0.0.1:8081/mcp`。

## 7. 日志、追踪与错误

- Web、MCP Server、Worker 共用 `@mcp/observability`。
- 结构化日志使用 Pino，输出 JSON Lines，包含 timestamp、level、service、environment、requestId 和当前 Trace 的 traceId/spanId。
- 日志级别支持 trace/debug/info/warn/error/fatal，由 `LOG_LEVEL` 控制，默认 info。
- 敏感字段先递归脱敏，再由 Pino redact 二次保护。Authorization、Cookie、Token、Secret、Password、API Key、Credential、密文以及请求/响应正文不得写入日志。
- 分布式追踪使用 OpenTelemetry SDK 和 W3C Trace Context。HTTP 入口创建 Server Span，校验并提取外部 `traceparent`，向下游传递当前 Span 的 `traceparent` 与 `x-request-id`。
- 配置 `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` 或 `OTEL_EXPORTER_OTLP_ENDPOINT` 后，通过 OTLP/HTTP 导出 Trace；可选使用 `OTEL_EXPORTER_OTLP_TRACES_HEADERS` 或 `OTEL_EXPORTER_OTLP_HEADERS` 配置 Collector 认证 Header。未配置 Collector 时服务仍可启动。
- API 错误使用统一 `code`、`message`、`requestId`；客户端不返回堆栈、内部路径或上游原始错误正文。
- Web 统一 API 异常入口必须输出结构化诊断日志，至少包含 requestId、method、path、status、errorCode、异常 name/message/stack 和有限层级 cause；4xx 使用 warn，5xx 使用 error。
- 异常消息、堆栈和 details 必须经过文本级与字段级脱敏；不得记录请求/响应正文、完整 URL、Authorization、Cookie、Token、Secret、Password、API Key 或凭证明文。
- Connector 的安全拒绝错误可附带机器可读 reason、hostname、地址数量/地址族等诊断元数据；禁止记录被拒绝的实际 IP 列表或完整目标 URL。

## 8. SaaS 安全边界

- 浏览器身份和平台用户映射由 Web OIDC 会话负责；MCP Resource Server 的 OAuth Access Token 与 Web Session 是不同凭证，不得混用。
- 租户身份和成员权限必须由服务端验证后构造 TenantContext；不得信任请求体或模型参数中的 tenantId/userId。
- 业务 Token 和 Provider Key 由 Web/Worker 凭证模块管理。生产凭证使用 OpenBao Transit 包装 DEK；OpenBao Token 只注入可信 Web/Worker，绝不能注入 MCP Server。
- Tool Registry 的发现权限不等于执行权限；工具执行时仍须经过统一 ToolExecutionService 的授权、参数校验、凭证解析、Connector 和审计流程。
- MCP Server 不得绕过私有内部 API 边界直接读取 SaaS 数据库或凭证。
- Worker 启动必须配置 `REDIS_URL`、`WEB_INTERNAL_URL`、至少 32 字节的 `INTERNAL_SERVICE_SECRET`、普通 RLS `DATABASE_URL` 和独立 `OUTBOX_DATABASE_URL`；后者必须使用 `deploy/postgres/worker-outbox-role.sql` 创建的最小权限账号。生产环境 `REDIS_URL` 必须使用 `rediss://` 且包含 Redis ACL 密码；Web 内部防重放 Redis 与 Worker BullMQ 队列均在启动时拒绝明文或未认证的生产 Redis URL。不得复用 Web/Worker 普通数据库账号作为 Outbox 全租户扫描账号。
- Outbox PostgreSQL 记录是任务投递权威；Redis/BullMQ 只负责调度。队列消息仅携带 taskId 与非可信 tenantId 查询提示，Worker 必须回查 PostgreSQL 并由 Web 再次校验任务、成员、工具版本和幂等策略。
- Worker 可通过 `QUEUE_NAME`、`QUEUE_CONCURRENCY`、`OUTBOX_POLL_INTERVAL_MS`、`OUTBOX_BATCH_SIZE` 和 `OUTBOX_LEASE_MS` 调整运行参数；Task Attempt 默认每 10 秒续租、45 秒过期，BullMQ stalled job 重新投递后由 PostgreSQL 原子接管过期 Attempt。旧 Worker 的迟到成功/失败结果不会覆盖当前 Attempt。可通过 `TASK_ATTEMPT_LEASE_MS` 和 `TASK_ATTEMPT_HEARTBEAT_MS` 调整租约与心跳，心跳间隔必须小于租约的一半。生产 Redis 应启用 ACL、TLS、持久化和网络白名单；不得将 Redis 凭证提交到仓库。
- SaaS 高风险工具会在 Tool List 中标记 `requiresConfirmation`。MCP Server 必须通过 MCP Elicitation 请求用户明确确认，用户拒绝、未勾选或客户端不支持 Elicitation 时不得执行。确认记录由 Web 签发，5 分钟过期，只绑定当前 tenant/user/tool/version/参数 SHA-256 摘要，执行时在 PostgreSQL 中原子消费；数据库不保存原始业务参数。

具体实现状态、未完成集成和生产部署门禁，以 [开发任务计划](./DEVELOPMENT-PLAN.md) 为准。

## 9. 兼容性约束

SaaS 模式的商标业务能力由 Web Tool Registry 和 ToolExecutionService 提供；独立本地兼容模式保留旧的商标 Tools、Resources、Prompts、Elicitation 与本地文件上传。修改协议能力、端点、工具参数或 Skills 时，必须同步更新本指南和自动化测试。


## SaaS OpenAPI 异步导入（BE-09）

- 通过 `POST /api/v1/openapi/imports` 提交 `sourceUrl` 或 `document`（二选一）以及 `options.namespace`，可选绑定 `options.connectionId`。
- 接口返回 HTTP 202 和 `importId`；通过 `GET /api/v1/openapi/imports/{importId}` 查询 `queued/processing/succeeded/failed` 状态、候选操作、Draft 预览和可定位错误。
- 文档最大 1 MiB；远程 URL 必须 HTTPS，且只由 Web 的 SEC-01 Connector 拉取；远程 `$ref` 默认拒绝。
- 导入结果只生成待审核 Draft 预览，不自动创建已发布工具。原始文档不会通过状态查询接口回显。
- 处理链路：PostgreSQL `openapi_imports` + Outbox → BullMQ → Worker → 签名内部 API → OpenApiImportService。


## SaaS Web OIDC 登录回调故障诊断

- Web 登录使用 OIDC Authorization Code + PKCE；回调必须通过事务 Cookie 签名、State、Nonce、ID Token 签名、Issuer、Audience 和有效期校验。排障时不得关闭这些校验。
- 回调失败时，服务端会输出 `[auth/callback] authentication failed` 结构化诊断字段：`stage`、安全格式化后的 `errorName`，以及可选的安全错误码。阶段可区分授权响应、回调参数、事务校验、Token 交换与 ID Token 验证、身份和 Session 持久化。
- 日志刻意不记录异常消息、授权码、State、Nonce、PKCE verifier、Cookie、Token、Client Secret 或用户资料。浏览器仍只收到通用 `/login?error=authentication_failed`，避免向客户端暴露内部错误。
- 根据日志中的 `stage` 定位服务端问题：事务校验阶段检查回调参数及事务 Cookie；Token 阶段检查 OIDC Discovery、Token Endpoint、JWKS 与 Auth0 应用配置；身份/Session 阶段检查 PostgreSQL 连接、迁移和身份/会话表写入权限。不要将敏感配置或完整请求/响应内容粘贴到日志或工单。

- 本地 Auth0 应用的 Allowed Callback URLs 必须包含实际配置的 `OIDC_REDIRECT_URI`，并与协议、主机、端口和路径完全一致。


## SaaS Web Dashboard 租户上下文初始化

- 受保护 Dashboard 在渲染租户业务页面前，先调用 `POST /api/v1/tenant-context` 完成幂等初始化；浏览器不会自行写入租户 Cookie。
- 当前请求已有 `mcp_tenant_id` 时，服务端通过当前 OIDC Session 和 TenantService 重新校验成员关系，不覆盖有效的用户选择；若该租户已失效，则清理旧 Cookie 并尝试恢复到其他有效成员租户。
- Cookie 缺失时，服务端从当前用户的成员关系中选择第一个状态有效的租户，并在响应中设置 HttpOnly、SameSite=Lax、Path=/ Cookie；生产环境启用 Secure。
- 自动选择使用 TenantService 再次验证成员关系。租户业务页面在初始化完成前不会发起数据请求，避免 `TENANT_NOT_SELECTED`。
- 没有有效租户成员关系时，引导用户前往 `/tenants` 创建租户或通过邀请加入；租户创建/切换仍由原有服务端 API 写入 Cookie。
- Cookie 仅表示当前选择，不是授权凭证。所有租户 API 仍须按当前 Session 重新校验租户成员关系和状态；不得信任浏览器传入的 tenantId。


## SaaS Web 管理端 Ant Design 与侧栏

- Ant Design 的消息提示必须通过 `App.useApp()` 获取上下文实例；禁止使用静态 `message.success/error`，避免静态函数无法读取 ConfigProvider 动态主题。
- Spin 加载提示使用 `description`；Space 纵向布局使用 `orientation="vertical"`；Alert 标题使用 `title`，不再使用已弃用属性。
- Dashboard 侧栏在响应式断点收起时必须保留可访问的折叠/展开触发器；不能仅设置 `collapsedWidth={0}` 而隐藏导航入口。


## SaaS Tool Registry 管理端（FE-04）

- `/tools` 展示当前租户自有 Tool Draft/Published/Disabled/Deprecated，以及当前租户可发现的公共工具；公共工具只提供查看和受控测试，不显示租户级发布、禁用或回滚操作。
- 新建和编辑 Draft 使用 `POST /api/v1/tools`、`GET /api/v1/tools/{toolId}` 与 `PATCH /api/v1/tools/{toolId}`。每次 Draft 修订追加不可变 Tool Version；已发布/禁用工具不能通过 Draft 编辑接口修改。
- 参数 JSON Schema、执行配置、响应映射、确认策略和幂等策略必须通过 Tool Registry 服务端白名单校验。执行配置不接受 Base URL、Authorization、Cookie、Token 或其他凭证字段；Base URL 和受保护 Header 始终由服务端业务连接及凭证解析器提供。
- 发布通过 `POST /api/v1/tools/{toolId}/publish` 明确指定版本；界面在确认前展示版本、风险等级、确认策略和发布影响。禁用通过 `POST /api/v1/tools/{toolId}/disable` 撤销当前发布记录。
- 版本列表来自 `GET /api/v1/tools/{toolId}`。回滚通过 `POST /api/v1/tools/{toolId}/rollback` 重新发布选定历史快照，不改写既有版本记录。
- 受控测试通过 `POST /api/v1/tools/{toolId}/test`，当前 API 仅允许测试已发布工具；测试请求只包含业务参数，服务端仍通过 ToolExecutionService 重新执行授权和参数校验。
- OpenAPI 导入成功后，通过 `GET /api/v1/openapi/imports/{importId}/candidates` 获取候选；管理端支持关键词筛选、支持状态筛选、批量选择可支持操作，并通过 `POST /api/v1/openapi/imports/{importId}/selection` 保存所选 operationId。随后调用 `POST /api/v1/openapi/imports/{importId}/drafts` 生成/复用 Draft。
- OpenAPI 候选只允许选择本次导入产生的 operationId；不支持的操作不可勾选。导入和 Draft 生成不会自动发布，必须在工具列表中单独审核并发布。

## EXT-02 外部 Provider 真实验收

- 当前首批真实验收范围：Auth0、本地部署 OpenBao Transit、Qwen、阿里云 OSS。Mock/CI Adapter 测试不等于真实 Provider E2E；逐项状态和证据以 EXT-02 验收矩阵为准。
- SaaS ObjectStorage Factory 使用 STORAGE_PROVIDER、STORAGE_BUCKET、STORAGE_REGION、STORAGE_ENDPOINT、STORAGE_ACCESS_KEY_ID、STORAGE_ACCESS_KEY_SECRET。既有服务的 OSS_* YAML 属性不会被该 Factory 自动读取，部署层必须显式映射；禁止把真实凭证提交到仓库。
- 阿里云 OSS 使用 `ali-oss` Signature V4（`authorizationV4: true`）；SDK Region 必须是 OSS 专用格式（如 `oss-cn-guangzhou`）。Adapter 会将历史 `cn-guangzhou` 自动规范化为 `oss-cn-guangzhou`，新部署配置应直接使用 OSS 专用 Region ID。 V4 下载预签名必须调用 SDK 的 `signatureUrlV4("GET", expires, undefined, key)`；不得使用默认 `signatureUrl()`，后者是旧版 V1 签名接口。
- 本轮 OSS 测试 Bucket 为 zy-file2026，测试对象必须位于 ext-02-acceptance/ 前缀。仅删除本轮创建的对象。ObjectStorage Adapter 的签名 URL 有效期上限为 86,400 秒；7 天（604,800 秒）配置超出该上限，不能直接用于 SaaS Adapter。
- EXT-02 OSS Smoke 按 Put、Head、Get/SHA-256、签名 URL 生成/下载、Delete 和删除验证分别输出结果；清理重试独立记录。RAM 权限按 `docs/EXT-02-RUNBOOK.md` 限定到 `ext-02-acceptance/` 前缀，禁止通过 Bucket 全权限或公共读绕过失败。
- EXT-02 扩展 Smoke 还可验证专用 OpenBao Key Rotation（独立测试 Key + 分离 App/Operator Token）、旧密文解密与 Rewrap、新版本解密；禁止轮换业务 Key。
- OSS 过期签名测试使用 1 秒 URL 并验证匿名下载返回 HTTP 403；受限 RAM 拒绝测试使用独立 `STORAGE_DENIED_ACCESS_KEY_ID` / `STORAGE_DENIED_ACCESS_KEY_SECRET`，仅验证本 Run 测试对象。
- Qwen 负向测试开关：`QWEN_INVALID_KEY_TEST=1`、`QWEN_INVALID_MODEL_TEST=1`、`QWEN_INVALID_ENDPOINT_TEST=1`、`QWEN_TIMEOUT_TEST=1`。这些仅是测试入口，真实执行结果以 EXT-02 验收记录为准。
- Auth0 真实 Discovery/JWKS 和资源服务器负向测试使用 `bun run auth01:negative`；独立测试 Token 通过 `MCP_AUTH_WRONG_AUDIENCE_TOKEN`、`MCP_AUTH_MISSING_READ_SCOPE_TOKEN`、`MCP_AUTH_MISSING_CALL_SCOPE_TOKEN`、`MCP_AUTH_EXPIRED_TOKEN`、`MCP_AUTH_REVOKED_ACCESS_TOKEN` 注入。正向交互式 SDK 授权仍使用 `bun run auth01:sdk-client`。撤销 Refresh Token 不保证已签发的自包含 Access JWT 即时失效，必须如实记录观察结果。
- Qwen SaaS BYOK 通过 Provider 配置和 Provider Credential 管理；不要把独立 Runtime 的 QWEN_API_KEY 环境变量误认为 SaaS Provider Credential 已配置。Qwen Base URL 必须使用用户百炼工作空间和地域实际提供的兼容 API 地址。
- OpenBao Token 仅注入 Web/Worker 可信进程；MCP Server 不得获得该 Token。生产环境不得通过放宽 TLS、Transit Key 属性或权限策略来通过验收。
- `bun run ext02:smoke` 默认依次加载仓库根目录 `.env.local` 与 `apps/web/.env.local`，便于复用本地 Web 配置；同名变量由后加载的 `apps/web/.env.local` 覆盖，Shell 已导出的变量优先级最高。真实凭证不得提交到仓库。
- 详细步骤见 EXT-02-RUNBOOK.md。
