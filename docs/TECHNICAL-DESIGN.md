# MCP SaaS 通用接入平台技术设计

- 设计版本：V2.7
- 基线规格：docs/SPEC.md V2.7
- 状态：V2.7 架构基线；实现状态与验收证据以 `docs/DEVELOPMENT-PLAN.md` 和 `main` 分支为准
- 说明：本文定义目标设计，不代表模块已经实现。

## 1. 目标与边界

将现有 MCP Server、模型无关 Runtime、Skills、文件上传和商标导入能力，渐进演进为公共 MCP SaaS 接入平台。支持多租户、多业务连接、业务 Token 绑定、用户自带模型 API Key（BYOK）、平台公共工具和租户工具，以及 REST、OpenAPI 3.x 和专用 Adapter。

核心原则：

1. 平台负责平台身份、租户隔离、MCP 客户端授权、凭证安全、工具发布和执行治理、审计与用量。
2. ERP、CRM、OA 等目标业务系统负责最终业务身份、角色、数据范围和操作权限判断。
3. MCP Server 是协议网关，不是业务领域服务，不直接读取数据库、Redis、KMS 或业务凭证。
4. Next.js Web 是 SaaS 应用和统一应用服务宿主。
5. Runtime 在 Web 应用内运行，直接调用统一应用服务，不通过 MCP Server 绕行。
6. Worker 作为同版本后台进程，通过统一应用服务执行任务。
7. 不提前拆微服务；只有出现可量化的吞吐、资源、故障隔离或团队协作需求时再评估拆分。

本文与 docs/SPEC.md V2.7 配合使用。用户已确认的 V2.7 决策以 docs/ADR 中记录为准；ADR 细化 V2.7 未具体规定的实现边界，不推翻其产品范围和安全红线。

## 2. 当前仓库事实与目标架构差异

INF-02 实施前的历史基线提交为 `585044b03a8a859c8350db263dd1089ffd35696d`。以下是历史说明，不代表当前 main 分支的目录状态。

### 2.1 已落地的当前目录

截至本设计文档修订时，`main` 已包含以下 Workspace 和模块：

- `apps/web/src/app`、`apps/web/src/modules`：Next.js App Router，以及 identity、tenant、connections、credentials、tools 等 SaaS 模块。
- `apps/mcp-server/src`：独立 Express 5 + 官方 MCP SDK 服务，包含协议入口、认证、文件存储、Token 存储和商标仓库客户端。
- `packages/core`、`packages/contracts`、`packages/config`、`packages/database`、`packages/observability`：领域核心、共享契约、配置、PostgreSQL/Drizzle 和可观测性基础。
- `adapters/rest/src`：安全 REST Connector Adapter。
- `workers/src`：Worker 进程入口与启动骨架。
- 根目录 `src/runtime`、`src/providers`、`src/skills` 仍保留现有模型 Runtime、Provider 和 Skills Runtime；`skills/` 下保留业务 Skill 文档。

### 2.2 尚未完成的目标能力

目录存在不等于业务能力已交付。Redis/BullMQ 任务投递、完整 ToolExecutionService 执行链路、对象存储 Provider、生产环境身份/客户端互操作及其他后续模块，必须以对应任务的代码、测试和验收记录为准。当前任务状态以 `docs/DEVELOPMENT-PLAN.md` 为准。

本文后续目录结构仍描述目标模块边界；实际迁移应渐进进行，保持现有 MCP、Runtime、Skills、文件上传和商标导入行为，不得为匹配目录而机械搬迁。

## 3. 总体架构

### 3.1 逻辑架构

~~~text
管理浏览器
    │
    ▼
Next.js Web 应用
├── App Router / UI
├── SaaS Route Handlers
├── Application Services
├── Model Runtime
└── 基础设施适配
    ▲
    │ 私有内部 API
MCP Server
├── MCP 协议
├── OAuth Resource 校验
├── Tool List / Call
└── Internal API Client

Web / Runtime / Worker
          │
          ▼
统一应用服务与领域核心
├── Tenant / Identity
├── Authorization
├── Connection / Credential
├── Tool Registry / Execution
├── Connector / Adapter
├── Audit / Usage
└── Task Application
          │
   ┌──────┼─────────┐
   ▼      ▼         ▼
PostgreSQL Redis    S3
          │
        BullMQ
          │
        Worker

KMS/密钥服务：为凭证密文提供信封加密密钥管理
~~~

MCP Server 与 Web 之间使用私有内部 API。Runtime 与 Worker 在可信服务边界内直接调用统一应用服务。三个入口必须使用相同领域规则和应用服务，不得复制授权、凭证选择和工具执行逻辑。

### 3.2 部署单元

初期两个核心应用部署单元：

| 部署单元 | 职责 |
|---|---|
| Web | Next.js 管理端、SaaS API、BFF、应用服务、Provider Runtime |
| MCP Server | 独立 Express 5 + 官方 MCP SDK 协议网关 |

Worker 是可独立启动的后台进程，不是第三套业务微服务。生产可单独扩容 Worker 进程，但必须与 Web 共用代码、领域模块、数据库模型和发布版本。

PostgreSQL、Redis、S3、KMS 是基础设施，不属于应用微服务。

### 3.3 模块依赖

~~~text
HTTP / MCP / Worker Entry
          ↓
Application Services
          ↓
Domain Core + Ports
          ↑
Infrastructure Adapters
~~~

- Domain Core 不依赖 Next.js、Express、BullMQ、Drizzle 或具体 Provider SDK。
- Application Service 编排领域规则，通过 Port 调用 Repository、Connector、Credential Resolver、Queue 等能力。
- Infrastructure 实现 Port。
- Route Handler 只做认证上下文接入、参数校验、应用服务调用和响应转换。
- MCP Server 只做 MCP 协议、OAuth 资源访问校验、工具发现/调用转发和内部 API 客户端。
- Worker 只做队列消费、任务上下文恢复、应用服务调用和任务结果处理。
- Runtime 负责模型交互和 Tool Calling；工具执行必须调用 ToolExecutionService。

禁止跨模块直接读取其他模块私有 Repository 或内部表结构。

## 4. 技术栈及选择

| 层 | 目标选择 | 理由与限制 | 替代方案及边界 |
|---|---|---|---|
| 运行时 | **Node.js 24** | 本地开发、Docker、CI、Web、MCP Server、Worker 和全部脚本统一版本 | 不保留 Node.js 22 过渡或回退基线 |
| 包管理 | **Bun + Bun Workspaces** | 唯一依赖安装、锁文件和脚本执行工具，锁文件为 `bun.lock` | 不混用 npm install/npm ci，不维护多套锁文件 |
| 语言 | TypeScript strict | 当前项目已采用 | 不引入另一套服务端语言 |
| Web | Next.js App Router | 一个应用承载管理端、SaaS API、BFF 和 Runtime | React + Vite 需另建 API/BFF，不符合当前决策 |
| MCP | 现有 Express 5 + 官方 MCP SDK | 保留已有协议入口和能力 | Fastify/Hono 需迁移，当前没有替换收益 |
| UI | React + Ant Design | 适合后台表格、表单和权限管理 | MUI/自研组件带来迁移成本 |
| 数据库 | PostgreSQL | 事务、约束、RLS、JSONB 和成熟备份能力 | MySQL 缺少同等 RLS 模型；SQLite 不适合作共享 SaaS 主库 |
| ORM | Drizzle ORM | TypeScript Schema、SQL 可控、迁移轻量 | Prisma 抽象更重；原生 SQL 可局部使用但不混用迁移系统 |
| 队列 | Redis + BullMQ | 用户已确认，支持延迟、重试、并发和 Worker | pg-boss 可减少 Redis 队列依赖，但不符合当前确认 |
| 对象存储 | **ObjectStorage Port + OSS / S3 / R2 Provider** | 阿里云 OSS、AWS S3、Cloudflare R2 可按部署配置选择；业务层使用统一接口 | 本地文件仅开发/测试适配器 |
| 身份 | 成熟 OIDC/OAuth 平台 | 不自行实现身份提供方；同一平台优先承担 OIDC 和 MCP OAuth | 缺少 MCP 必需能力时再评估独立 OAuth AS |
| 凭证加密 | KMS + 信封加密 | 主密钥与数据库分离，支持轮换 | 环境变量主密钥仅用于临时开发 |
| 模型 | BYOK Provider Adapter | 保留 Qwen、DeepSeek、Claude、OpenAI-compatible | Provider 能力需逐项测试，不能假设完全一致 |
| 可观测性 | Pino + OpenTelemetry | 结构化日志、跨进程 Trace | 初期不强制商业 APM |

### 4.1 Node.js 与包管理基线

目标工程唯一运行时为 **Node.js 24**，覆盖本地开发、Docker 构建/运行镜像、GitHub Actions、Web、MCP Server、Worker、测试、构建、Lint 和发布脚本。`package.json` 的 `engines`、CI setup、Docker 基础镜像及开发文档必须一致；不保留 Node.js 22 作为过渡版本。

目标工程唯一包管理工具为 **Bun**：使用 Bun Workspaces、`bun install`、`bun run` 和 `bun.lock`。迁移完成后移除 npm 安装/CI 流程及其他锁文件；不得同时维护 npm 与 Bun 两套依赖解析结果。Node.js 24 是运行时，Bun 是包管理/脚本工具，二者职责不同。

上述是目标基线；当前仓库尚未完成 Node 24 / Bun 工程迁移。本 PR 只更新设计，不修改 Docker、CI、package.json、锁文件或依赖。

## 5. 目标目录结构

~~~text
mcp/
├── apps/
│   ├── web/
│   │   └── src/
│   │       ├── app/                  # Next 页面、Route Handlers
│   │       ├── modules/              # SaaS 业务模块
│   │       ├── components/           # UI
│   │       ├── server/               # 服务端装配与 Runtime
│   │       └── lib/                  # Web 基础设施
│   └── mcp-server/
│       └── src/
│           ├── protocol/
│           ├── auth/
│           ├── tools/
│           └── internal-api/
├── workers/
│   └── src/{consumers,processors,schedulers}/
├── packages/
│   ├── core/                         # 领域模型、规则、Ports
│   ├── contracts/                    # API 与服务间契约
│   ├── database/                     # Drizzle Schema、Repository、迁移
│   ├── queue/                        # BullMQ 封装
│   ├── api-client/
│   ├── config/
│   └── observability/
├── adapters/{rest,openapi,trademark}/
├── providers/{qwen,deepseek,claude,openai-compatible}/
├── skills/
├── tests/
└── docs/
    ├── SPEC.md
    ├── TECHNICAL-DESIGN.md
    ├── DATABASE-DESIGN.md
    ├── API-DESIGN.md
    └── ADR/
~~~

这是渐进式目标结构，不是当前文件树的逐项镜像。MCP Server 的服务代码已位于 `apps/mcp-server/src`；模型 Runtime、Provider 和 Skills Runtime 仍位于根目录 `src/runtime`、`src/providers`、`src/skills`，业务 Skill 文档位于 `skills/`。文件存储、Token 存储和商标仓库客户端由 `apps/mcp-server/src` 下的 MCP Server 模块维护。后续迁移必须按任务逐步实施，不得机械搬迁。

## 6. 核心模块职责

| 模块 | 职责 | 不负责 |
|---|---|---|
| identity | OIDC 身份映射、会话 | 业务系统权限 |
| tenant | 租户、成员、角色、可信上下文 | 目标系统数据权限 |
| connections | Base URL、环境、认证类型、连接状态 | 模型可控 URL |
| credentials | 业务凭证和 Provider Key 的加密、验证、选择、撤销 | 向模型暴露秘密 |
| authorization | 平台角色、Scope、工具执行策略 | 替代业务系统授权 |
| tools | 工具定义、Schema、版本、发布、发现 | 任意 HTTP |
| connectors | URL 安全、HTTP、凭证注入、响应限制 | 模型调用 |
| adapters | REST/OpenAPI/商标业务转换 | 绕过 Connector |
| providers | 模型 Provider 请求适配 | 业务 Token 读取 |
| runtime | Agent、多轮、Tool Calling、Streaming、取消 | 凭证管理和工具授权 |
| tasks | 任务创建、状态、取消、幂等 | 直接执行长任务 |
| workers | BullMQ 消费和处理器调度 | 绕过应用服务 |
| audit | 租户审计与独立平台级审计；只保存白名单元数据 | 保存秘密或敏感正文 |
| usage | 工具、模型、文件、连接用量 | 本阶段支付和自动扣费 |

## 7. 核心接口职责

- TenantContext：经服务端验证的 tenantId、userId、issuer、subject、clientId、authorizationId、scopes、requestId、expiresAt。
- TenantContextFactory：仅从已验证 OIDC/OAuth 会话或内部服务断言构造上下文。
- AuthorizationService：验证租户成员、平台角色、Scope 和 Tool 发布范围。
- CredentialResolver：按用户、租户、连接/Provider 配置解析凭证；只提供可信执行句柄，不暴露明文对象。
- PlatformAdminAuthorizer：通过当前已验证 PlatformSession 的 userId 查询 platform_admins active 记录；不接受请求体角色或 isAdmin 声明。平台管理员写操作使用事务级 app.current_platform_admin_id，上下文只在授权通过后建立。
- ToolRegistry：按授权上下文列出可发现工具并读取发布版本；Draft 修订追加不可变 Tool Version，发布历史只允许撤销标记更新。
- ToolExecutionService：统一执行入口，完成授权、参数校验、连接解析、凭证解析、确认策略、Connector 调用和审计。
- Connector：受控 HTTP 访问，不接受模型提供 Base URL 或受保护 Header。
- ProviderCredentialResolver：个人 Provider Key 优先；只有个人凭证不存在且租户明确允许时，才使用共享 Key。
- ModelProvider：统一请求/响应/流式/取消接口，各 Provider 保留能力差异。
- TaskApplicationService：创建、查询、取消任务，持久化任务与 Outbox。
- QueuePublisher/QueueConsumer：封装 BullMQ，领域层不依赖 BullMQ 类型。
- AuditWriter：统一记录事件，自动剔除凭证、Authorization、Cookie 和敏感正文。

### 7.1 统一工具执行服务

~~~text
MCP Client
 → MCP Server
 → OAuth Resource Token 验证
 → 私有内部 API（服务身份认证）
 → Web 重建/校验 TenantContext
 → ToolExecutionService
 → Connector / Adapter
 → 目标业务系统

Next.js Runtime
 → Runtime Tool Dispatcher
 → ToolExecutionService（进程内直接调用）
 → Connector / Adapter
 → 目标业务系统
~~~

MCP Server 不访问数据库、Redis、KMS 或业务凭证。Runtime 不通过 MCP Server 调用自身工具。Worker 如需执行 Tool，也必须经同一应用服务和可信任务上下文。

### 7.2 REST Tool 执行契约（BE-07）

- Tool 名称固定为 `namespace.externalName`；namespace 由平台保留清单约束，租户工具不能覆盖。
- `execution_config` 仅支持 `connectionId`、`method`、`path`、`timeoutMs`、`maxResponseBytes`、`contentType`。方法限制为 GET/HEAD/POST/PUT/PATCH/DELETE，Content-Type 仅支持 JSON 和表单。
- `path` 的 `{name}` 占位符消费同名参数；GET/HEAD/DELETE 剩余参数进入 Query，POST/PUT/PATCH 剩余参数进入 JSON/表单 Body。
- `response_mapping` 支持 `bodyFormat`、`path` 和 `sensitiveFields`；默认按字段名屏蔽凭证类字段，并丢弃原型污染键。
- 高风险工具或 `confirmation_policy.required=true` 时必须由服务端确认记录批准；默认确认器拒绝，模型不能自行确认。
- `idempotency_policy.enabled=true` 的写操作必须提供幂等键，并以受控 `idempotency-key` Header 传递。
- Tool/Connection 只能收紧部署层 Connector 的超时和响应上限；上游错误只返回稳定错误码。
- 决策细节与后续扩展边界见 `docs/ADR/ADR-009-unified-tool-execution-and-rest-contract.md`。

### 7.3 模型 Provider 与 BYOK 运行时（BE-08）

- Qwen、DeepSeek、Claude、OpenAI-compatible 适配器由 `adapters/model-providers` 共享；根目录 `src/providers/*` 仅做兼容 re-export。
- `apps/web/src/modules/providers` 负责配置校验、能力声明、`ProviderRuntimeService` 和 Adapter 工厂；MCP Server 不进入该依赖图。
- BYOK 解析只接受可信 `TenantContext`：个人 Key 有效时优先；个人 Key 不存在且策略允许时才回退共享 Key；失效/过期/撤销不回退。
- 凭证明文在 `ProviderCredentialService` 回调期间以 Buffer 传递；适配器仅持有该 Buffer 的引用，在构造和普通对象生命周期内不缓存不可清零的 Key 字符串；只有发起 HTTP 请求时才转换为 Header 字符串。凭证服务在回调成功或异常退出时统一 `fill(0)`；已被调用方保留的 Provider 实例在回调结束后必须 fail-closed，不能再次发起认证请求。
- 能力差异显式声明；当前 tokenUsage 为 false，流式/工具调用/取消均声明为 true。
- Provider 管理 HTTP 接口和 Token 用量统计不在本阶段。

### 7.4 OpenAPI 3.x 导入（BE-09）

- `adapters/openapi` 是纯解析/生成适配器；URL 拉取必须由 `apps/web/src/modules/openapi` 经 SEC-01 Connector 完成。
- 只支持 OpenAPI 3.x 和 BE-07 可执行子集：Path 参数、GET/HEAD/DELETE Query、写操作 JSON/表单 Object Body。
- 远程 `$ref` 默认拒绝；本地引用检测循环；单操作失败记录 JSON Pointer，不阻断整份文档。
- 导入只生成 Draft，并通过 BE-06 `validateToolDefinition` 二次校验，绝不自动发布。
- 异步 Worker、导入状态持久化和原始文档存储依赖 TASK-01/TASK-02/OBJ-01。
- 详见 `docs/ADR/ADR-011-openapi-import-and-draft-generation.md`。

### 7.5 Skills 版本与运行时（BE-10）

- `skills`/`skill_versions` 保存平台/租户 Skill 元数据和不可变内容；发布只切换 `current_version`。
- 平台 Skill 仅 Platform Admin 管理；租户 Skill 仅 Owner/Admin 写；RLS 隔离租户并隐藏平台 Draft。
- 写入前扫描 Authorization/Token 赋值、已知 Key 前缀、私钥和 JWT；错误只报告行号。
- `SkillRuntimeCatalog` 每次读取前复核成员关系，只返回已发布版本并验证内容摘要/大小；SaaS MCP Server 通过签名 Web 内部 API 和官方 `SkillsExtension` 读取远程目录，独立本地模式保留 filesystem Skills。
- 详见 `docs/ADR/ADR-012-skill-versioning-and-runtime-visibility.md`。

### 7.6 任务、幂等与 Outbox（TASK-01）

- PostgreSQL 是任务状态唯一权威；创建任务、幂等记录和 Outbox 事件在同一事务提交。
- 幂等摘要绑定租户/操作/工具/输入/时间字段；相同键不同摘要返回 `IDEMPOTENCY_CONFLICT`。
- Outbox Dispatcher 逐事件条件认领，投递成功标记 published，失败指数退避并最终进入 dead；专用 Dispatcher 仅读取路由和投递所需元数据，不读取业务命令或凭证。
- Worker 使用 `claimForExecution` 行锁 + 条件更新原子认领，重复消息被安全忽略；任务、幂等记录和 Outbox 事件仍由 PostgreSQL 事务保证一致性。
- 详见 `docs/ADR/ADR-013-task-outbox-and-queue-boundaries.md`。

### 7.7 BullMQ Worker 运行框架（TASK-02）

- `packages/queue` 只暴露 QueuePublisher/QueueConsumer Port；BullMQ 是调度投递实现，不承载业务状态。
- BullMQ 消息只携带任务路由所需标识；Worker 进入 RLS 上下文读取任务行，再以数据库任务记录的 `createdBy/tenantId` 重建可信 TenantContext，消息中的 tenantId 不作为身份来源。
- Worker 使用 Task Attempt 租约、心跳和尝试代次保护并发执行；可安全证明尚未触达上游的过期尝试可重新排队，已越过上游执行边界且结果不确定的尝试不得自动重放；旧 Worker 的迟到结果不能覆盖新尝试。
- 可重试失败写回 queued + Outbox，由 Outbox 重新投递；达到上限进入 failed。Worker 支持 SIGTERM/SIGINT 优雅关闭；未注册处理器明确失败，不静默丢弃。
- 生产环境 Worker Redis 配置必须使用 `rediss://` 并启用密码/ACL 认证；应用启动校验不替代 Redis 服务端 ACL、证书和网络白名单验收。

### 7.8 对象存储与迁移（OBJ-01/02）

- 业务层只依赖 ObjectStorage Port；OSS、S3、R2 与 Local 实现位于 `packages/storage`。
- 上传记录 provider/bucket/objectKey/checksum；凭证由 Secret Manager/KMS 注入，不写入源码。
- 迁移逐对象校验源/目标 SHA-256；校验失败不切换读取路径。Provider 切换与历史对象迁移是两个独立动作。
- 详见 `docs/ADR/ADR-014-object-storage-and-migration.md`。

### 7.9 API 机器契约（API-01）

- `packages/contracts/openapi/saas-v1.json` 是已排期 API 的机器契约；新增端点必须先登记 operationId、请求/响应 Schema、错误码和幂等行为。
- 成功响应统一 `{code:0,message,data}`，错误响应 `{code,message,requestId}`；内部 MCP 端点使用独立服务身份。
- Zod 请求契约位于 `packages/contracts/src/saas-api.ts`，与 OpenAPI 测试交叉校验。
- 详见 `docs/ADR/ADR-015-api-contract-normalization.md`。

### 7.10 内部 MCP API 服务身份（API-02）

- `/internal/v1/mcp/*` 只接受短期 HMAC 服务令牌；生产优先 mTLS。
- 令牌绑定 method/path/body 摘要并使用 jti 防重放；Web 重新验证租户成员、MCP 授权数据库状态和 Scope。
- 内部工具调用只走统一 ToolExecutionService；MCP Server 不直连数据库、Redis、KMS、对象存储或业务凭证。
- 取消入口当前明确返回 `REQUEST_NOT_CANCELLABLE`，待执行服务支持取消信号后实现。
- 详见 `docs/ADR/ADR-016-internal-service-identity.md`。

### 7.11 管理端基础（FE-01）

- Next.js App Router + Ant Design 6；`AppProviders` 集中主题/语言 Token，业务页面不散落样式魔法值。
- `(dashboard)` 布局在服务端解析会话与当前租户角色，未登录重定向登录页；导航过滤仅用于体验，API 仍逐请求授权。
- 提供 Dashboard、登录页、响应式侧栏、跳过链接、加载/空/错误状态；页面默认 Server Component，交互外壳为最小 Client Component。
- 其余管理页面在 FE-02..05 交付。

### 7.12 部署单元（OPS-01）

- Web 与 MCP Server 使用独立镜像；Worker 使用独立镜像并可独立扩缩容，三者共享同版本代码与数据模型。
- 镜像使用 Node 24 + Bun 构建、非 root 运行、健康检查；MCP Server 镜像不包含数据库/Redis/KMS 客户端权限。
- `deploy/compose.example.yml` 提供 PostgreSQL、Redis、Web、MCP、Worker 的本地/预发拓扑与占位配置；真实密钥由编排平台/Secret Manager 注入。
- 容器构建与启动验证待具备 Alpine 包仓库/目标编排环境的 CI 执行。

## 8. 核心业务流程

### 8.1 登录和租户切换

1. 浏览器跳转成熟身份平台执行 OIDC 登录。
2. Web 验证 Issuer、签名、Audience、Nonce、有效期。
3. 使用 issuer + subject 查找平台用户映射。
4. 查询用户租户成员关系。
5. 租户切换时服务端再次验证成员状态和租户状态。
6. 构造短生命周期 TenantContext。
7. 每个 SaaS API 请求重新建立或验证上下文，不信任浏览器提交的 tenantId。

### 8.2 MCP 客户端授权与调用

1. MCP Client 发现受保护资源和授权服务器元数据。
2. 使用 Authorization Code + PKCE 完成 OAuth 授权。
3. MCP Server 验证 Access Token 的 Issuer、Audience、Scope、有效期和撤销状态。
4. MCP Server 使用内部服务凭证调用 Web 私有 API。
5. Web 验证服务身份和受信任授权声明，重新检查授权与租户成员状态。
6. Web 构造可信 TenantContext，执行工具发现或调用。
7. ToolExecutionService 完成工具状态、Scope、平台权限和参数 Schema 校验。
8. Connector 解析当前用户业务 Token 并注入目标请求。
9. 目标业务系统最终判断业务权限。
10. Web 返回脱敏结果，MCP Server 转换为 MCP Tool Result。

工具可发现不代表业务系统必然允许调用。

### 8.3 Runtime 模型和工具调用

1. Runtime 从服务端会话取得 TenantContext。
2. ProviderCredentialResolver 选择个人 Key；仅当个人 Key 不存在且租户允许时使用共享 Key。
3. Runtime 调用模型 Provider。
4. 模型返回 Tool Call 后，Runtime 校验工具名和参数。
5. Runtime 直接调用 ToolExecutionService，不调用 MCP Server。
6. ToolExecutionService 执行与 MCP 请求相同的授权和 Connector 逻辑。
7. 工具结果按最小必要原则返回模型。
8. 记录 Provider 用量、工具用量和审计事件。

模型参数不得包含 tenantId、userId、credentialId、providerCredentialId、connectionId、Base URL 或 Authorization。

### 8.4 凭证替换

1. 验证操作者权限。
2. 创建 pending_validation 凭证记录。
3. 在不影响现有凭证的情况下验证新凭证。
4. 验证成功后事务化切换绑定和状态。
5. 旧凭证按策略撤销/失效。
6. 记录审计，不记录明文凭证。
7. 验证失败时保留旧凭证。

### 8.5 异步任务

1. SaaS API 验证权限、参数和 Idempotency-Key。
2. PostgreSQL 事务内创建 Task、幂等记录和 Outbox Event。
3. Outbox Dispatcher 将任务 ID 发布到 BullMQ。
4. Worker 获取任务并条件更新认领任务。
5. Worker 从数据库任务记录校验租户并重建可信上下文。
6. Worker 调用对应 Application Service。
7. 更新任务、尝试记录、审计和用量。
8. 重试耗尽进入失败/死信处理并告警。

## 9. 身份认证与权限控制

三层身份/授权：

| 层 | 机制 | 目的 |
|---|---|---|
| 平台身份 | OIDC | 确定用户是谁 |
| MCP 客户端授权 | OAuth 2.1 + PKCE | 确定客户端能访问哪些平台资源 |
| 业务系统授权 | 业务 Token | 目标系统判定操作和数据权限 |

同一成熟身份平台优先同时提供 OIDC 与 OAuth Authorization Server 能力，但 OIDC ID Token 不得当作 MCP Access Token。必须验证 MCP Authorization、Protected Resource Metadata、Authorization Server Metadata、Audience、Scope、PKCE、Redirect URI、撤销和 Refresh Token 轮换。若现有身份平台缺少必要能力，才评估独立 OAuth AS。

TenantContext 只能由服务端认证中间件或验证过的内部服务断言构造。内部 API 不能只携带 tenantId/userId；Web 必须验证 MCP Server 服务身份，重新确认 OAuth 授权、租户成员关系和授权状态。

### BE-02 Web OIDC 身份接入落地约束

Web 使用通用 OIDC Provider Adapter；当前不将 Auth0 或其他供应商写死为生产身份平台。登录采用 Authorization Code + PKCE S256，transaction cookie 由服务端 HMAC 签名，回调校验 state 后交换授权码。ID Token 使用 Discovery issuer 和 JWKS 公钥验证，当前只接受 RS256；验证 Issuer、Audience、azp、Nonce、exp、iat、nbf 和 sub。

平台用户映射键为 `issuer + subject`，不得使用 Email 作为身份主键或自动关联条件。Session 使用 256-bit 随机不透明 Cookie，数据库只保存 SHA-256 哈希，并支持服务端撤销。Session 与 OIDC 浏览器身份会话不等同于 MCP OAuth Access Token；MCP Resource Server 必须继续执行独立的 Audience、Scope 和撤销验证。

Next.js 路由：`GET /api/auth/login`、`GET /api/auth/callback`、`GET /api/auth/session`、`POST /api/auth/logout`。本地/CI 使用生成式 RSA 密钥和 Mock OIDC Fetch；不代表真实 Provider 联调或生产可用性。生产 Provider 选型、租户配置和真实 E2E 必须另行验收。

权限顺序：

1. 平台身份有效。
2. MCP OAuth 授权有效（MCP 请求）。
3. 租户和成员状态有效。
4. Scope 允许。
5. Tool 已发布且未禁用。
6. 平台/租户角色允许。
7. Connection 和 Credential 属于当前租户，选择规则允许。
8. 高风险操作确认已满足。
9. 目标业务系统最终判定业务权限。

## 10. 参数校验与异常处理

- HTTP、内部 API、任务输入和 Tool 参数都执行运行时 Schema 校验。
- 使用 Zod 做应用边界校验；Tool 对外输入 Schema 同步形成 MCP/JSON Schema 契约。
- 未知安全敏感字段必须拒绝，不能静默忽略 tenantId、credentialId、Authorization 等字段。
- 错误分为认证、授权、参数、凭证、连接、SSRF、上游、限流、幂等冲突和内部错误。
- 对外响应返回稳定错误码、可理解消息和 requestId，不返回 SQL、堆栈、Token、内部路径和完整上游响应。
- 业务系统 401/403 保留语义，但不暴露敏感细节。
- 超时、取消、网络失败和结果未知必须区分。
- 高风险工具缺少明确用户确认时默认拒绝；无确认交互能力的入口不得自动批准。

## 10.1 SEC-01 Connector 网络安全边界

所有业务系统 REST、OpenAPI 和 Adapter 出站请求必须经 Connector Port；Domain Core 只定义请求/响应契约，网络实现位于 adapters/rest，不得在 Tool/Runtime/Worker 中直接调用 fetch、http.request 或第三方 HTTP SDK 访问业务 Base URL。

当前安全出口实现约束：

- 只允许 HTTPS；默认仅 443 端口，其他端口必须由部署配置显式允许。
- Base URL 和 Path 来自服务端 Connection/Tool 配置；Path 必须保持在 Base URL 路径前缀下，拒绝绝对 URL、路径穿越、编码斜杠/反斜杠。
- DNS 查询所有 A/AAAA 结果；任意结果为私网/保留地址即拒绝；连接时通过自定义 lookup 固定到已校验 IP，避免解析与连接之间 DNS rebinding。
- 拒绝 IPv4 私网、环回、链路本地、共享地址、文档、基准测试、多播/保留地址；IPv6 仅允许全球单播范围并排除特殊用途/转换地址。
- 每次重定向都重新校验协议、端口、DNS 和 IP；默认最多 3 次；只允许 GET/HEAD 自动跟随；跨 Origin 时移除 Authorization、Cookie、X-API-Key 等可信凭证 Header。
- 模型/普通请求 Header 与服务端 Credential Resolver 的 trustedHeaders 分开；Host、Authorization、Cookie、Proxy-Authorization、Content-Length、Transfer-Encoding 等不得由普通 Header 提交，Host 始终由 HTTP 栈生成。
- 每请求超时默认 10 秒；请求体/响应体默认各 1 MiB、最大配置 10 MiB；全局并发默认 20、等待队列默认 100；租户默认 120 次/分钟。
- 不读取代理环境变量、不自动代理、不自动重试；写请求遇到重定向直接拒绝。响应 Header 仅返回白名单字段，Cookie 等敏感响应头不回传。

限流和并发当前是单进程保护，多实例全局限流仍需后续 Redis 共享实现与验收。BE-04 连接测试及 BE-07 REST Tool 执行路径已接入 Connector；OpenAPI URL 拉取也通过 Connector 执行 SSRF 校验。仍须持续核对新增 Adapter/业务出站请求是否统一经过该 Port；不得将单进程限流描述为多实例全局保护。

## 11. 日志与可观测性

结构化日志至少包含 timestamp、level、service、environment、requestId、traceId、tenantId、userId、clientId、connectionId、toolId、toolVersion、durationMs、status、errorCode。

禁止记录明文 Token、API Key、Authorization、Cookie、密码、文件正文、敏感请求/响应体和完整模型上下文。

Trace 跨 MCP Server → Web 内部 API → Connector → Worker 传播。外部 trace/request ID 需校验格式，服务端生成唯一 requestId。

关键指标：MCP Tool 调用量/成功率/P95、Provider 请求成功率/延迟/Token 用量、上游 HTTP 状态、PostgreSQL 连接池和 RLS 拒绝、Redis/BullMQ 积压/重试/死信、凭证验证失败、SSRF 拦截、文件容量和过期清理。

初期使用 Pino 和 OpenTelemetry 标准；Prometheus/Grafana 按运维环境决定。

INF-03 落地约束：
- Pino 输出 JSON Lines；统一注入 service、environment、requestId、traceId、spanId；日志字段递归脱敏并启用 Pino redact。
- OpenTelemetry SDK 在 Web、MCP Server、Worker 进程初始化；HTTP 入口创建 Server Span，W3C Trace Context 通过 `traceparent` 提取和传播。
- Trace 使用 OTLP/HTTP Exporter；通过 `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`（完整 traces URL）或 `OTEL_EXPORTER_OTLP_ENDPOINT`（自动追加 `/v1/traces`）启用导出。Collector 未配置时不阻止服务启动。
- Collector 认证 Header 使用 `OTEL_EXPORTER_OTLP_TRACES_HEADERS` 或 `OTEL_EXPORTER_OTLP_HEADERS`；环境变量中的 Header/密钥不得写入日志。
- 当前阶段手动创建 HTTP Server Span；后续接入数据库、Redis、Provider 和 Connector 时，应按实际边界增加 instrumentation 与业务 Span，不得伪造未采集的调用指标。

## 12. 缓存与一致性

Redis 用于 BullMQ、限流、短期非敏感缓存和必要协调。可缓存已发布 Tool Schema、OIDC JWKS、连接健康状态等。

缓存 Key 必须包含 tenantId 或授权范围。不得缓存明文业务 Token/Provider Key，不得把长期权限判断作为事实来源。

Tool 发布/禁用、成员移除、OAuth 撤销、凭证撤销时主动失效相关缓存。撤销类操作以数据库状态为准，必要时使用短 TTL 或在线 introspection，不能依赖长 TTL。

## 13. 事务与并发控制

- PostgreSQL 事务边界由 Application Service 定义。
- RLS 通过事务级 SET LOCAL 设置租户上下文，不使用连接级 SET。
- 外部 HTTP 不持有长事务。
- 凭证绑定切换、Tool 版本发布、成员角色变更、OAuth 撤销、Task+Outbox 创建使用事务。
- Tool 发布采用版本号/乐观锁。
- 任务认领使用状态条件更新或租约机制。
- 凭证替换使用唯一约束和事务。
- Redis 锁不是数据库唯一约束的替代品。

## 14. 幂等与重复请求

创建任务、OpenAPI 导入、文件处理、商标导入、凭证替换和有副作用的 Tool 使用 Idempotency-Key。

服务端保存 tenant、操作范围、幂等键、规范化请求摘要、状态、结果引用和过期时间。相同键相同摘要返回原任务/结果；相同键不同摘要返回 IDEMPOTENCY_CONFLICT。

不能对所有 POST 自动重试。上游写请求超时且无法确定是否提交时标记结果未知，优先查询业务状态或人工核对。若目标业务 API 支持幂等键，应传递稳定操作键。

## 15. 外部服务调用与失败处理

Connector 是所有业务 API 网络访问的唯一受控边界：

- Base URL 由 Connection 提供，模型不可覆盖。
- Method/Path 来自已发布 Tool 版本。
- Authorization 由 CredentialResolver 注入。
- Header 白名单；禁止模型覆盖 Host、Authorization、Cookie。
- 限制协议、端口、DNS 解析 IP、IPv4/IPv6 私有/回环/link-local/metadata 地址。
- 处理 DNS rebinding、重定向复检、代理和底层连接目标。
- 限制超时、响应体大小、并发、速率。
- 默认不跟随重定向；如允许，每一跳完整复检。
- 只读请求可按明确错误类别有限重试；写请求必须具备幂等保证才允许重试。
- 上游错误响应先脱敏、映射，再进入模型上下文。

Provider 调用独立于 Connector。Provider 超时、限流、无效 Key、模型不支持 Tool Calling 等错误映射为稳定 Runtime 错误。

## 16. 文件存储与资源管理

现有本地 FileStorage 仅作为单机开发/测试适配器。SaaS 生产通过统一 `ObjectStorage` Port 访问对象存储，提供三个可选 Provider：

- `AliyunOssStorageProvider`：阿里云 OSS。
- `S3StorageProvider`：AWS S3 及兼容 S3 API 的存储。
- `CloudflareR2StorageProvider`：Cloudflare R2。

通过部署配置选择一个默认 Provider（Provider、Endpoint/Region、Bucket、凭证等）；业务模块只依赖 `ObjectStorage`，不得直接导入厂商 SDK。各 Provider 统一实现上传、下载/流读取、删除、存在性/元数据查询、短期签名 URL（能力存在时）和分段上传等必要能力；对厂商能力差异通过能力声明处理，不假设完全一致。

数据库保存文件元数据、Provider 标识、Bucket/逻辑容器、Object Key、ETag/校验和与状态。切换 Provider 不会自动搬迁历史对象；必须提供可追踪的迁移任务、完整性校验、切换/回滚策略。租户对象 Key 继续使用 `tenants/{tenantId}/files/{fileId}` 命名空间，授权与配额由平台统一控制。

对象 Key 使用租户前缀 tenants/{tenantId}/files/{fileId}。文件下载必须验证 TenantContext 和文件归属；预签名 URL 短期有效。

上传需校验大小、MIME/文件签名（按业务允许类型）、文件名、租户配额和恶意内容扫描策略。文件元数据状态包括 pending、available、failed、expired、deleted。对象写入与数据库记录需设计补偿清理，避免孤儿对象。

## 17. 数据迁移策略

采用渐进迁移：

1. 保留现有 MCP Server 入口、工具名称、Skills 协议和商标导入行为。
2. 建立 Workspace 和共享 contracts/core，不立即移动所有现有文件。
3. 把现有 MCP 工具依赖逐步包裹成 Adapter/Port。
4. 建立 PostgreSQL Schema、迁移和 RLS。
5. 引入身份、租户、连接和凭证服务。
6. 商标 Token 从本机文件迁移到租户凭证体系前，先定义用户/租户归属；不得自动将本机 Token 视为 SaaS 全局凭证。
7. 文件存储接入统一 ObjectStorage Port，提供 OSS、S3、R2 Provider；保留本地适配器用于开发/测试，厂商切换通过配置和显式数据迁移完成。
8. Runtime 工具执行从 MCP Client 调用迁移为 ToolExecutionService 进程内调用时，保留原 MCP Client 运行模式作为兼容/测试能力，确认行为等价后再调整默认入口。
9. 迁移使用版本化数据库脚本，先备份、验证、可回滚；不修改已提交历史迁移。

## 18. 部署与环境配置

Web、MCP Server、Worker 使用同仓库同版本，但分别设置运行时权限：

- Web：数据库、Redis、KMS、当前 ObjectStorage Provider、Provider 凭证执行权限。
- MCP Server：MCP OAuth Resource 验证所需公钥/Introspection 权限、内部 API 服务身份；无数据库、KMS 和业务凭证读取权限。
- Worker：数据库、Redis、按任务所需的 KMS/当前 ObjectStorage Provider 权限；通过应用服务处理业务。
- Runtime：在 Web 可信执行边界内读取 Provider Key；不得读取业务 Token。
- Connector：在受控执行路径内短暂使用业务 Token。

配置集中校验，密钥由 Secret Manager/KMS 管理。开发、测试、生产使用独立数据库、Redis、对象存储前缀和密钥。生产不允许开放未认证内部 API。

## 19. 测试策略

- 单元测试：TenantContext、授权策略、凭证解析/回退、Schema、错误映射。
- 数据库集成：RLS、SET LOCAL、连接池复用、复合约束、事务回滚。
- API 测试：身份、租户、连接、凭证、Provider、Tool、Task。
- MCP 协议测试：OAuth 元数据、授权、Tool List/Call、取消和错误映射。
- 内部 API 安全测试：服务身份、签名过期、重放、伪造租户声明。
- Connector 安全测试：SSRF、DNS rebinding、重定向、IPv6、Header 注入、超时和响应体限制。
- 队列测试：Outbox 投递、重复消息、Worker 崩溃恢复、退避重试、死信和取消。
- 文件测试：租户隔离、预签名 URL 到期、孤儿对象清理、过期清理。
- Provider 测试：每家 Provider 单独验证 Tool Calling、JSON Schema、Streaming、取消、错误和 Token 统计。
- E2E：管理端 → SaaS → MCP Client → Web ToolExecutionService → 目标业务系统。

Mock、集成、真实 Provider API E2E 和真实业务系统 E2E 分开报告。未真实调用不得声称真实 E2E 通过。

## 20. 暂缓/不适用项

- 计费套餐、支付、自动扣费：本阶段不实现，只保留用量和配额扩展点。
- 微服务拆分：当前没有必要。
- Service Account：本阶段不实现。
- 独立 Runtime 服务：不需要，Runtime 作为 Web 内模块。
- 自研 OIDC Provider：不需要。
- 多数据库：不需要，PostgreSQL 为业务主库。
- 多队列系统：不需要，统一 Redis + BullMQ。
- XA 分布式事务：不引入；使用本地事务、Outbox、幂等和补偿。

## 21. 实施前验证项

1. Node.js 24 与现有 MCP SDK、Express、Provider SDK、构建和部署兼容性；所有执行环境均统一 Node 24。
2. Bun Workspaces、`bun.lock`、安装缓存、CI 与 Docker 中 Bun 版本固定和可复现安装策略。
3. Drizzle Driver 与连接池对事务级 RLS 的支持。
4. OIDC/OAuth 平台是否满足 MCP Authorization、资源元数据、Audience、Scope、客户端注册和撤销能力。
5. KMS 供应商、密钥轮换、备份和灾难恢复。
6. BullMQ Redis 高可用、持久化、任务保留和死信运维。
7. 内部 API 的 mTLS 或签名令牌、服务身份轮换和重放防护。
8. OSS、AWS S3、Cloudflare R2 的 API 能力、Endpoint/Region、签名 URL、分段上传、生命周期、加密、费用和数据删除策略；Provider 能力差异及切换/迁移方案。

这些是设计落地前置验证项，不代表本次已经实现或通过。


## 数据库与 API 契约落地约束（V2.7 文档修订）

数据库访问层遵循 `docs/DATABASE-DESIGN.md` 与 ADR-005：不创建物理外键；关联完整性由应用服务事务校验、租户一致性校验、唯一约束和巡检保障。所有 PostgreSQL 表和字段必须维护中文 COMMENT，Drizzle Schema 与 Migration 同步。

API 层遵循 `docs/API-DESIGN.md`：接口进入实现前必须具有完整 OpenAPI 3.x 请求/响应契约，明确 Path/Query/Header/Body 参数、字段约束、认证授权、成功响应、错误响应、幂等和安全行为；路由清单不能替代接口契约。


## 22. INF-02 Workspace 落地记录

INF-02 在独立 Feature Branch 中建立以下 Workspace 边界：

- `apps/web`：Next.js App Router 最小可构建应用骨架。
- `apps/mcp-server`：现有 Express 5 + 官方 MCP SDK 服务入口及其配置、文件存储、Token 存储和商标仓库客户端。
- `packages/core`、`packages/contracts`、`packages/config`：共享包边界；具体领域能力分别由 BE-01、后续契约任务和 INF-03 实现。
- `workers`：后台进程包边界；队列和消费者由 TASK-01/TASK-02 实现。
- 根目录 `src/runtime`、`src/providers`、`src/skills/runtime.ts` 与 `skills/` 暂时保留，避免在 INF-02 中重写 Runtime 或改变 MCP Skills 加载语义。

INF-02 不引入数据库、Redis、BullMQ、租户、身份、凭证或工具执行业务。MCP Server 运行时工作目录仍固定为仓库根目录，以保持原有相对数据目录和环境变量行为。


## 23. MCP 2026-07-28 客户端注册与资源 Audience 约束

AUTH-01 以 MCP 2026-07-28 Authorization 规范作为供应商能力评估基线。客户端注册机制按以下优先级处理：

1. 已预注册客户端信息；
2. Authorization Server Metadata 声明支持时使用 Client ID Metadata Documents（CIMD）；
3. 仅为旧客户端兼容时使用 Dynamic Client Registration（DCR）。

MCP 2026-07-28 已将 DCR 标记为 Deprecated；新实现不得把开放 DCR 作为默认接入方式。CIMD 使用客户端控制的 HTTPS 元数据 URL 作为 client_id；授权服务器必须校验文档中的 client_id 与 URL 完全一致、校验 Redirect URI，并按安全要求限制远程获取和缓存。MCP Server 不负责替 OAuth Authorization Server 注册客户端。

资源绑定是强制安全边界：

- MCP Client 在 Authorization Request 和 Token Request 中都必须传递 RFC 8707 的 `resource`。
- Resource 值必须标识目标 MCP Server。
- Authorization Server 必须将该资源约束反映到 Access Token Audience（或等效的强资源绑定）。
- MCP Server 必须拒绝 Audience 不包含自身资源标识的 Token；不得只依赖签名、Issuer 或过期时间。

发现端点职责分离：

- MCP Server 发布 RFC 9728 Protected Resource Metadata，说明自身资源标识和 Authorization Server。
- Authorization Server 发布 RFC 8414 Authorization Server Metadata 或符合要求的 OIDC Discovery 文档，并公布支持的 CIMD 能力。
- OIDC ID Token 只用于身份认证，不得作为 MCP Resource Access Token。

供应商能力若处于 Experimental / Early Access，必须在 AUTH-01 能力矩阵中明确标记，并通过目标 MCP 客户端 PoC；不能把文档中“支持 OAuth/OIDC”直接等同于 MCP 当前版本合规。


## 24. AUTH-01 Auth0 Resource Server PoC 接入约束

Auth0 仅作为托管 SaaS PoC 候选，不等于生产身份平台最终批准。MCP Resource Server 使用独立 API Identifier 作为 OAuth Resource/Audience，不得使用 Auth0 Management API Audience。Issuer 从 Auth0 OIDC Discovery 获取并精确匹配，JWKS 仅从该 Issuer 发布的 Discovery 文档中发现；当前 PoC 只接受 RS256 JWT Access Token。

MCP Server 在启用 `MCP_AUTH_ISSUER_URL` 与 `MCP_AUTH_RESOURCE_URL` 两项配置后强制验证 Bearer Access Token，并发布 RFC 9728 Protected Resource Metadata。两项配置必须同时存在；均未配置时保留本地旧开发行为。工具发现要求 `tools:read`，工具执行要求 `tools:call`。认证层不得记录 Token、Authorization Header、Claims 或 Token 派生信息。

当前适配仅覆盖 JWT 签名、Issuer、Audience、exp/nbf、JWKS 缓存/轮换和工具 Scope；在线 Introspection/即时撤销、Refresh Token Rotation、CIMD 实际声明及客户端真实互操作仍需 PoC 验证。MCP-01 负责后续完整网关/内部 API 转发，不得把本阶段的资源认证中间件误认为完整 MCP SaaS 网关。


## BE-03 TenantContext 构造与租户成员授权

Web Route Handler 只从 HttpOnly `mcp_session` Cookie 调用 IdentityService 取得当前平台用户；`TenantContextFactory` 再以该 userId 和路径中的 tenantId 调用 TenantRepository，实时确认租户 active、成员关系 active，并从数据库读取当前角色。随后使用 BE-01 的 `createTenantContext` 创建不可变上下文，issuer/subject 来自服务端 Session，requestId 由服务端生成或严格校验，expiresAt 不晚于 Session 到期时间。

请求体、Query、Header、模型参数中的 userId/tenantId/role 均不能覆盖身份上下文。租户切换 Cookie `mcp_tenant_id` 仅保存 UI 选择，不具备授权效力；每个租户资源请求仍需重新验证成员关系和角色。DB 查询必须在同一事务中调用 `withUserContext` 或 `withTenantContext`，使用 SET LOCAL 语义，禁止连接级 SET。

平台角色只用于 SaaS 平台资源管理：Owner 可管理全部平台租户成员并转让 Owner；Admin 可邀请 Member、移除 Member 和撤销邀请；Member 仅有租户成员读取权限。它们不映射、不继承 ERP/CRM/OA 的业务角色。最后一位 Owner 保护依靠 Tenant 行锁和同事务计数/更新，邀请 Token 只保存哈希并要求 OIDC 已验证邮箱匹配。


## BE-05 OpenBao Transit 生产密钥实现

生产凭证加密后端采用自托管 OpenBao Transit；领域与应用服务继续只依赖 KeyEncryptionPort，不得直接依赖 OpenBao SDK/API。未来增加 AWS KMS 时，只新增 Adapter 并通过配置选择，不修改 CredentialService 或凭证数据加密流程。

### 信封加密边界

- 每条业务凭证/Provider Key 仍使用独立随机 256-bit DEK；凭证正文使用 AES-256-GCM 加密，AAD 绑定 tenantId、connectionId、credentialId、credentialScope 和 ownerUserId。
- OpenBao Transit 仅负责 DEK wrap/unwrap；OpenBao 不保存凭证正文，数据库保存 Transit ciphertext、OpenBao key ID、key version 及原有 AES-GCM 密文元数据。
- 传给 Transit 的 associated_data 使用稳定序列化的租户/连接/凭证身份元组，避免 DEK 密文被跨租户、跨连接或跨用户替换。
- Transit Key 固定使用 aes256-gcm96，必须支持 encrypt/decrypt；禁止导出、明文备份和删除。配置校验拒绝启用 derived 模式或禁用旧版本解密。
- Key Version 从 Transit ciphertext 的 vault:vN: 前缀提取，并与数据库记录的 key_version 交叉校验。解密由 OpenBao Key Ring 按密文版本选择历史密钥。

### 配置与启动检查

Web/Worker 的可信服务端配置使用 CREDENTIAL_ENCRYPTION_PROVIDER=openbao-transit、OPENBAO_ADDR、OPENBAO_TOKEN、OPENBAO_TRANSIT_MOUNT、OPENBAO_TRANSIT_KEY、OPENBAO_TIMEOUT_MS 和可选 OPENBAO_NAMESPACE。生产地址必须使用 HTTPS；不允许关闭 TLS 校验、URL 内嵌认证信息、查询参数或片段。启动/首次运行时检查 OpenBao 已初始化且未封存，并校验 Transit Key 类型、能力、导出/删除策略及最小解密版本。

本地 LocalDevelopmentKeyEncryption 仅允许 development/test。生产配置缺失、未知 Provider、OpenBao 不可达、Token 无权限、服务封存或 Key 元数据不符合要求时，凭证加密/解密均 fail-closed；不得退回本地密钥、明文、环境变量主密钥或其他凭证。

### 轮换与恢复

1. OpenBao 运维管理员先执行 Transit Key Rotate；新 DEK 包装自动使用最新版本。
2. 应用读取已保存的 key ID/version，旧版本密文仍由 OpenBao Key Ring 解密。
3. 对历史记录逐条执行 CredentialService 的 DEK envelope rotation。OpenBao Adapter 优先调用 Transit rewrap，DEK 不离开 OpenBao；跨 Provider 迁移（例如未来 OpenBao → AWS KMS）才通过 KeyEncryptionPort 的 unwrap/wrap 兼容路径。
4. 轮换任务需可重入，逐条更新密文包装元数据并审计旧/新版本；失败项保留旧包装并重试/人工处理。
5. 在数据库记录全部迁移并完成恢复验证前，不得提高 min_decryption_version、删除旧 Key Version 或删除 OpenBao Key。
6. OpenBao 存储/Seal Key 备份与恢复、Unseal/自动解封机制、Token 续期和 ACL 最小权限由部署运维手册执行；这些真实环境演练不能由 Mock 测试替代。

### Provider 可替换性

KeyEncryptionPort 只定义 DEK wrap/unwrap，并可选提供不返回明文的 provider-side rewrap。OpenBao 使用 Transit rewrap；未来 AWS KMS Adapter 可以实现同一 Port，若不支持 provider-side rewrap，则使用受控服务端 unwrap/wrap 兼容路径。数据库只存 provider key ID 和版本，不把 OpenBao 专有类型泄漏到领域层。

## 25. EXT-01 SaaS 商标 Adapter 与文件访问边界

独立本地模式和 SaaS 模式使用不同的商标调用边界。独立模式保留 `apps/mcp-server/src/warehouse-client.ts`、本地 FileStorage、TokenStorage 与 `import_trademark_excel`；SaaS 模式不复用这些本机状态，也不允许 MCP Server 直接读取 Web/对象存储。

SaaS Tool Registry 通过租户 Tool Version 发布 `trademark.import_excel`，其执行配置显式声明 `adapter: "trademark_import"`，绑定租户 Business Connection，并固定 POST 相对路径。导入是高风险写操作：必须要求一次性服务端确认，不启用自动重试或对 MCP 客户端声明幂等。Adapter 发送由租户/Connection/不可变 Tool Version/路径/fileId/importType 派生的确定性 `Idempotency-Key` 供上游去重；在真实仓库确认支持前，Tool Registry 保持 `idempotencyPolicy.enabled: false`。Tool 输入 Schema 仅允许 `fileId` 与 `importType`；`agencyId`、`upstreamUserId`、`agencyName` 和 multipart 字段名来自已发布版本的可信配置，不能由模型覆盖。`agencyId`/`upstreamUserId` 当前是租户级静态外部身份映射，不自动将 SaaS Member 映射为上游用户；Connection 必须使用 `user_then_tenant_shared` fallback，Credential 必须使用 `tenant_shared` scope 并与该映射一致；若 user_first 解析到个人凭证，Adapter 会 fail-closed。逐成员上游身份映射需单独设计，不能使用平台角色或 ID 猜测。

商标凭证由现有 CredentialService 解密并在回调范围内构造成 ConnectorAuthContext。旧仓库要求的 `token` Header 仅作为 custom Credential 中的可信 Header 名称开放；它不属于普通请求 Header，模型无法传入。SecureHttpConnector 仍负责 HTTPS、端口/DNS/SSRF 校验、DNS IP 固定、Header 分层、租户限流、并发、超时和请求/响应大小限制。

SaaS 文件由 Web FileService 的 `readForContext` 内部执行方法读取。每次调用重新校验 TenantContext 生命周期、租户/成员状态、文件归属、文件状态、Provider、大小和 SHA-256，再由 ObjectStorage Port 读取对象。文件正文不会进入 MCP 参数、模型上下文、Tool 审计或 Skill；不引入新的文件表、上传协议、签名 URL 传递链或分段上传。商标 Adapter 单文件限制 9,000,000 字节，Multipart 请求上限 10 MiB；专用 Connector 限制并发 2、队列 10、每租户 10 次/分钟，单请求超时不超过 60 秒。旧本地客户端默认 600 秒超时，SaaS 不绕过 SEC-01 上限；若真实仓库常规导入超过 60 秒，应后续设计异步导入/状态查询契约。更大文件和完整文件生命周期能力继续归属后续 OBJ-01 范围。

上游认证失败、授权拒绝、超时、限流、业务拒绝和不可用状态映射为稳定错误码，不返回上游错误正文。成功响应先进行结构化敏感字段脱敏，再限制返回长度。超时不能证明上游未处理请求，因此调用方必须先核对商标仓库结果再重试。业务系统继续负责最终角色和数据权限，SaaS 平台角色不映射为商标业务授权。

详细决策见 [ADR-017：SaaS 商标仓库 Adapter 与文件访问边界](./ADR/ADR-017-trademark-adapter.md)。
