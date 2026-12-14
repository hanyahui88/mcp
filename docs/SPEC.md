
# MCP SaaS 通用接入平台 V2.7

## 总体架构决策、管理端产品需求与工程开发规范

**文档状态：正式工程开发基线**

**版本：V2.7**

**GitHub 仓库：** https://github.com/hanyahui88/mcp

**目标分支：** `main`

**产品形态：** 公共 SaaS 平台

**核心模式：** BYOK + 业务系统 Token 绑定 + 多租户 + 多业务连接

**技术原则：** 单仓库、Next.js 模块化单体、MCP Server 独立部署、后台任务异步执行、MCP 与模型 Runtime 解耦。

---

# 一、产品定位与核心原则

将现有 MCP 项目逐步建设为通用 MCP SaaS 接入平台。

用户完成平台注册、登录、创建租户、配置业务连接、绑定业务 Token、配置模型 Provider 后，即可通过支持 MCP 的客户端发现和调用平台发布的工具。

平台不重复建设 ERP、CRM、OA 等业务系统自己的角色、菜单和数据权限系统。

平台负责身份认证、租户隔离、凭证管理、工具注册、工具执行、安全控制、审计和用量统计。

目标是让普通业务系统尽可能通过管理端配置 REST API 或导入 OpenAPI 3.x 文档接入 MCP，而不是每接入一个业务系统就开发一套新的 MCP Server。

## 1.1 核心原则

1. 管理端配置优先，尽可能减少代码级配置。
2. 普通 REST API 优先，OpenAPI 3.x 自动导入辅助接入。
3. 特殊业务通过 Adapter 扩展。
4. 业务系统负责最终业务授权。
5. 平台负责身份、租户隔离、凭证安全和执行治理。
6. MCP Server 不读取模型 Provider API Key。
7. Runtime 不读取业务系统 Token。
8. 管理平台和 SaaS 业务后端统一在一个 Next.js 应用中。
9. MCP Server 保持独立项目、独立部署。
10. 不提前拆分微服务，优先采用模块化单体。
11. 后台任务通过队列和 Worker 执行，不依赖 HTTP 请求生命周期。
12. 所有安全规则必须有自动化测试。
13. 所有代码修改必须同步更新 `docs/MCP_GUIDE.md`。
14. 不破坏现有 MCP、Runtime、Skills、文件上传和商标业务能力。
15. 保留未来独立扩容和服务拆分的能力，但不提前增加部署复杂度。

## 1.2 最终部署原则

初期采用：

**一个 GitHub 仓库 + 一个 Next.js SaaS 应用 + 一个独立 MCP Server + 按需运行的后台 Worker。**

Next.js SaaS 应用统一承载：

- 管理平台 Web。
- SaaS REST API。
- BFF。
- 用户和身份管理。
- 租户和成员管理。
- 业务连接管理。
- 凭证管理。
- API Key 管理。
- 工具注册和管理。
- OpenAPI 导入。
- Provider 管理。
- 模型 Runtime。
- 套餐和计费业务模块（本阶段仅预留，不实现支付和自动扣费）。
- 用量统计。
- 任务管理。
- 审计和系统设置。

MCP Server 独立承载：

- MCP 协议处理。
- Tools、Resources、Prompts。
- Skills 相关 MCP 能力。
- MCP 客户端连接。
- MCP 请求鉴权。
- 工具发现和调用入口。

后台 Worker 负责：

- 异步任务执行。
- OpenAPI 导入处理。
- 批量任务。
- 文件处理。
- 定时任务。
- 可靠重试。

Worker 与 Next.js 应用共享代码仓库、领域模块、数据模型和版本，不要求初期作为独立微服务建设。

---

# 二、正式技术选型

## 2.1 最终技术栈

本节描述目标工程基线，不代表所有组件已在当前仓库落地。当前实现状态与目标差异必须在实施 PR 中逐项验证并记录。

| 层级 | 最终选型 | 说明 |
|---|---|---|
| 运行时 | **Node.js 24** | 本地开发、Docker、CI、Web、MCP Server、Worker 和脚本统一版本，不保留 Node.js 22 过渡基线 |
| 包管理 | **Bun** | 统一使用 Bun Workspaces、Bun 脚本和 `bun.lock` |
| 服务端语言 | TypeScript | 严格类型检查 |
| Web 框架 | Next.js App Router | 管理端、SaaS API、BFF |
| 前端 | React + TypeScript | Next.js 页面和交互 |
| UI | Ant Design | 管理后台组件 |
| 样式 | CSS / Tailwind CSS | 按项目统一规范 |
| 服务端 API | Next.js Route Handlers | SaaS API 和 BFF |
| 服务端状态 | TanStack Query | 客户端 API 数据管理 |
| 客户端状态 | Zustand | 必要时使用 |
| 表单 | React Hook Form | 表单管理 |
| Schema | Zod | 参数和表单校验 |
| API 契约 | OpenAPI / TypeScript Contracts | 前后端契约 |
| MCP 服务 | 现有 Express 5 + 官方 MCP SDK | 独立 MCP Server |
| 数据库 | PostgreSQL | 主要持久化存储 |
| ORM | Drizzle ORM | 数据模型与迁移管理 |
| 缓存 | Redis | 限流、缓存、队列和任务协调 |
| 对象存储 | **ObjectStorage 接口 + Provider** | 阿里云 OSS、AWS S3、Cloudflare R2 三选一配置；业务模块不依赖厂商 SDK |
| 身份认证 | OIDC | 接入成熟身份服务 |
| MCP 授权 | OAuth 2.1 + PKCE | 标准授权流程 |
| 模型调用 | BYOK Provider | Qwen、DeepSeek、Claude、OpenAI-compatible |
| 密钥管理 | 信封加密 + KMS/受控密钥管理 | 凭证保护 |
| 部署 | Docker | Next.js 应用与 MCP Server 分开部署 |

### 技术选型约束

1. 管理平台正式采用 Next.js App Router，不再采用 React + Vite 作为管理端主框架。
2. Next.js 同时承载管理端页面、SaaS API、BFF 和服务端业务模块。
3. 不单独建设必须独立部署的 Admin API、Billing Service、Usage Service 或 Task Service。
4. Next.js Route Handlers 只负责 HTTP 请求解析、认证上下文接入、参数校验、调用应用服务和响应转换。
5. 不得将复杂业务逻辑直接堆在 Route Handler 中。
6. 核心业务逻辑必须放在明确边界的领域模块和应用服务中。
7. MCP Server 保持独立项目和独立部署，不因管理端采用 Next.js 而重写现有 MCP Server。
8. 模型 Runtime 在代码和领域职责上与 MCP Server 解耦，初期作为 Next.js 应用内的服务端模块运行。
9. 后台任务采用队列 + Worker 执行。
10. Worker 与 Next.js 共用业务模块、数据模型、配置和版本。
11. 对于长时间运行、可靠重试或定时调度的任务，不得依赖 Next.js HTTP 请求生命周期执行。
12. 整个工程统一使用 Node.js 24；Docker、CI、本地开发、Web、MCP Server、Worker 和脚本不得使用 Node.js 22 作为备用基线。
13. 统一使用 Bun 管理依赖、Workspace 和脚本，仓库只保留 `bun.lock`；不得混用 npm install/npm ci 或提交第二套锁文件。
14. 不强制替换现有 Express 5 MCP Server。
15. 不因统一技术栈而重写已经正常运行的 MCP Server。
16. PostgreSQL + Drizzle、Redis + BullMQ 是目标工程基础设施；加入工程前需验证 Driver、事务、RLS、队列重试和部署运维。
17. 对象存储通过 ObjectStorage Port 统一接入，支持阿里云 OSS、AWS S3、Cloudflare R2 Provider；通过部署配置选择具体 Provider，业务层不直接依赖厂商 SDK。
18. 依赖版本以 Node.js 24、Bun 和各 Provider 的兼容性验证结果为准。
19. 不为了追求技术新颖而增加没有业务价值的技术组件。

## 2.2 单仓库架构

正式采用：

**一个 GitHub 仓库 + 一套共享领域核心 + 一个 Next.js SaaS 应用 + 一个独立 MCP Server。**

目标目录：

```text
mcp/
├── apps/
│   ├── web/                       # Next.js 管理平台 + SaaS API + BFF
│   │   ├── src/
│   │   │   ├── app/               # App Router 页面、布局、Route Handlers
│   │   │   ├── modules/           # SaaS 业务模块
│   │   │   ├── components/        # React UI 组件
│   │   │   ├── server/            # 服务端应用服务和 Runtime
│   │   │   └── lib/               # 基础设施封装
│   │   └── package.json
│   │
│   └── mcp-server/                # 独立 MCP 协议服务
│       └── ...
│
├── packages/
│   ├── core/                      # 共享领域核心
│   ├── contracts/                 # API、MCP 和模块间契约
│   ├── database/                  # Schema、Repository、迁移
│   ├── api-client/                # 类型化 API Client
│   └── config/                    # 统一配置和校验
│
├── workers/                       # 后台 Worker 入口
│   └── ...
│
├── docs/
│   ├── MCP_GUIDE.md
│   ├── ARCHITECTURE_V2.6.md
│   ├── ADMIN_REQUIREMENTS_V2.6.md
│   └── SECURITY.md
│
├── skills/
├── tests/
├── package.json
└── ...
```

这是目标结构，不要求一次性机械搬迁现有代码。

开发前必须先检查当前仓库目录、现有依赖和实际运行入口。逐步迁移，不覆盖已有功能。

### 对象存储 Provider 选择

生产环境通过统一 `ObjectStorage` 接口访问对象存储，提供 `AliyunOssStorageProvider`、`S3StorageProvider`、`CloudflareR2StorageProvider` 三种实现。部署配置选择一个默认 Provider，并配置 Endpoint/Region、Bucket、凭证和路径风格等参数；不得把厂商差异泄漏到业务模块。

数据库文件记录保存 `storage_provider`、`bucket`（或逻辑容器标识）、`object_key`、`region`（适用时）、`etag`、校验和及对象状态。切换 Provider 不等于自动迁移历史对象；需要显式迁移任务、校验、双读/切换策略和回滚方案。Provider 凭证由 Secret Manager/KMS 管理，禁止写入代码和数据库明文。

### Next.js 应用内部模块边界

`apps/web` 是一个可独立构建和部署的模块化单体，不是把所有代码写进 Next.js 路由。

建议至少划分以下业务模块：

```text
apps/web/src/modules/
├── identity/              # 登录、身份映射、会话
├── tenant/                # 租户、成员和角色
├── connections/           # 业务连接
├── credentials/           # 业务凭证和模型密钥管理
├── tools/                 # 工具管理和执行编排
├── providers/              # 模型 Provider 与 BYOK
├── runtime/                # Agent、模型调用、Tool Calling、Streaming
├── billing/                # 套餐、订阅、计费规则（按产品阶段启用）
├── usage/                  # 用量记录、统计和配额
├── tasks/                  # 任务创建、状态、取消和结果
├── audit/                  # 审计
└── settings/               # 平台和租户设置
```

模块之间通过明确的应用服务、领域接口和类型化契约协作，禁止跨模块随意访问内部实现。

### Next.js 目录组织约束

建议采用：

```text
apps/web/src/
├── app/
│   ├── (auth)/
│   ├── (dashboard)/
│   ├── (admin)/
│   └── api/
│
├── modules/
│   ├── identity/
│   ├── tenant/
│   ├── connections/
│   ├── credentials/
│   ├── tools/
│   ├── providers/
│   ├── runtime/
│   ├── billing/
│   ├── usage/
│   ├── tasks/
│   ├── audit/
│   └── settings/
│
├── components/
├── server/
├── lib/
└── types/
```

`app` 主要负责页面、布局、路由和 HTTP 入口。

`modules` 负责业务领域和应用服务。

`server` 负责服务端基础能力和运行时编排。

`components` 负责可复用 UI。

不得将数据库查询、计费规则、凭证解密和复杂业务逻辑直接写在页面或组件中。

## 2.3 部署单元与运行入口

初期正式部署单元控制为两个：

| 部署单元 | 包含职责 | 部署方式 |
|---|---|---|
| web | Next.js 管理端、SaaS API、BFF、用户/租户/权限、连接/凭证、工具管理、计费/用量、模型 Runtime 和任务管理接口 | 一个 Next.js 应用，独立构建和部署 |
| mcp-server | MCP 协议、Tools、Resources、Prompts、Skills、MCP OAuth 资源访问入口 | 独立项目、独立构建和部署 |

后台 Worker 是执行形态，不是初期必须拆分的业务微服务：

- 任务创建、查询、取消、状态管理和结果查询由 Next.js SaaS 应用提供 API。
- 耗时任务通过 Redis 队列或可靠任务队列提交。
- Worker 从队列消费任务，执行 OpenAPI 导入、文件处理、批量任务和定时任务。
- Worker 与 Next.js 共用业务模块、数据模型、配置和版本。
- 初期 Worker 可以与 Next.js 使用同一代码仓库、同一版本和同一部署交付流程。
- 如运行环境要求独立进程，应将其视为同一应用的后台进程，而不是单独设计一套微服务。
- 不允许在 Next.js HTTP 请求中直接执行不可控的长时间任务。

模型 Runtime 是 Next.js 应用内的独立业务模块，不作为初期第三个独立部署单元。

它与 MCP Server 保持代码职责、凭证访问和安全边界上的解耦。

同仓库不代表所有模块必须在同一进程；模块化单体也不代表未来永远不能拆分。

只有在吞吐量、资源隔离、团队协作或故障隔离有明确需求并完成架构评估后，才考虑拆分部署。

## 2.4 架构隔离红线

- 浏览器端 React 代码不得直接访问数据库、Redis 或 KMS。
- 只有受信任服务端进程（Next.js Web 与受控 Worker）可以按最小权限通过受控基础设施层访问数据库、Redis、ObjectStorage Provider 和 KMS。MCP Server 不得直接访问这些基础设施；Worker 只能获得其任务类型所需的最小权限。
- Next.js SaaS 应用与 MCP Server 必须复用共享领域核心和契约，不得各自复制租户、凭证和工具授权规则。
- 不允许在不同入口重复实现租户、凭证和工具授权规则。
- MCP Server 不读取模型 API Key。
- Runtime 不读取业务系统 Token。
- 模型不能指定租户、用户、连接或凭证。
- 平台管理员不默认获得租户业务凭证。
- Next.js 页面、Route Handlers 和 Server Actions 必须使用统一应用服务。
- Worker 不得绕过租户隔离、凭证管理和审计规则。
- Next.js 的服务端能力不得成为绕过核心业务授权的通道。

---

# 三、身份、租户与授权

## 3.1 三层身份和授权

### 第一层：OIDC 平台身份

接入成熟 OIDC 身份服务。

身份唯一映射使用：

```text
issuer + subject
```

不能仅通过 email 关联用户。

OIDC 登录成功后仍然需要验证租户成员关系。

一个用户可以属于多个租户。

租户切换必须经过服务端校验。

本地开发和 CI 使用 Mock OIDC，保证自动化测试不依赖外部身份服务。

### 第二层：OAuth 2.1 MCP 客户端授权

采用标准 OAuth 2.1 + PKCE。

要求：

- Authorization Code。
- PKCE。
- State。
- 严格 Redirect URI 校验。
- Audience 校验。
- Scope 校验。
- Access Token 过期和撤销。
- Refresh Token 安全轮换（如启用）。
- 客户端授权记录。

按适用的 MCP Authorization 规范实现资源服务器和授权服务器元数据发现。

支持相应的标准 Well-Known 元数据端点，包括：

- OAuth Authorization Server Metadata（RFC 8414）。
- OAuth Protected Resource Metadata（RFC 9728）。

实际端点路径应依据 MCP 服务的部署路径和协议规范确定，不得仅为了满足固定 URL 而实现错误的发现路径。

平台接入成熟 OIDC 身份服务，不自行从零实现完整 OIDC Provider。

### 第三层：业务系统授权

业务系统最终判定当前用户是否可以执行操作。

MCP 根据可信 TenantContext 和当前连接配置，解析用户业务 Token，并在服务端 HTTP 请求中注入。

目标业务系统负责校验：

- Token 有效性。
- 用户身份。
- 业务角色。
- 数据权限。
- 操作权限。
- 资源归属。

工具可以被发现，不代表工具调用一定成功。

业务系统返回 401、403 或业务错误时，平台应保留明确错误语义，同时脱敏敏感信息。

## 3.2 平台角色

| 角色 | 权限 |
|---|---|
| Platform Admin | 平台级管理 |
| Tenant Owner | 租户所有者 |
| Tenant Admin | 租户管理 |
| Tenant Member | 普通成员 |

平台角色不等于业务系统角色。

Platform Admin 不因拥有平台权限而自动取得业务系统 Token。

## 3.3 可信 TenantContext

TenantContext 必须由服务端身份认证和授权中间件构造。

建议字段：

```text
tenantId
userId
platformSubject
issuer
clientId
authorizationId
scopes
requestId
expiresAt
```

禁止从模型工具参数、Prompt 或普通请求体读取以下字段来决定身份或凭证：

```text
tenantId
userId
clientId
credentialId
authorizationId
baseUrl
Authorization
```

不能使用 TypeScript 类型标记代替运行时可信校验。

## 3.4 多租户隔离

必须覆盖：

1. TenantContext。
2. Repository tenant 条件。
3. PostgreSQL RLS。
4. 数据库复合唯一约束。
5. Redis Key namespace。
6. S3 tenant prefix。
7. 审计 tenantId。
8. 凭证租户归属。
9. Tool 发布范围。
10. Admin API 授权。

### PostgreSQL RLS

所有租户业务表必须包含 `tenant_id`，并按需要启用 RLS。

统一通过事务包装器执行租户数据库操作：

```text
withTenantContext(tenantId, async (tx) => {
  // 在可信事务上下文中执行租户数据访问
});
```

事务内使用：

```sql
SET LOCAL app.current_tenant_id = '...';
```

不得使用连接级 `SET` 保存租户上下文。

必须确保：

- 每次操作都在明确事务内执行。
- 提交或回滚后上下文自动失效。
- 连接池复用时不会串租户。
- RLS 默认拒绝。
- 应用数据库角色不得拥有 `BYPASSRLS`。
- 表所有者绕过风险得到处理，必要时使用 `FORCE ROW LEVEL SECURITY`。
- 不允许仅依赖 Repository 条件实现隔离。
- RLS 上下文设置和 SQL 参数均使用安全参数化方式。

必须测试不同租户并发访问和连接池复用。

---

# 四、业务连接与凭证管理

## 4.1 业务连接模型

数据关系：

```text
Tenant
  ├── Members
  ├── BusinessConnections
  │     ├── ConnectionConfig
  │     ├── Tools
  │     └── UserCredentialBindings
  ├── ModelProviderBindings
  ├── MCPClients
  ├── AuditLogs
  └── UsageRecords
```

一个租户可以有多个业务连接。

例如：

```text
租户 A
├── ERP - 生产环境
├── ERP - 测试环境
├── CRM - 生产环境
├── OA - 生产环境
└── 商标系统 - 生产环境
```

## 4.2 Connection 字段

| 字段 | 说明 |
|---|---|
| connectionId | 内部唯一 ID |
| tenantId | 所属租户 |
| name | 连接名称 |
| systemType | REST / OpenAPI / Adapter |
| baseUrl | 业务 API 基础地址 |
| environment | production / staging / development |
| authType | 认证方式 |
| status | 连接状态 |
| fallbackPolicy | 凭证回退策略 |
| timeout | 请求超时 |
| createdAt | 创建时间 |
| updatedAt | 更新时间 |

Base URL 和认证方式只能由可信 Connection 配置决定。

模型不得覆盖。

## 4.3 user_first 凭证规则

本阶段采用 `user_first`。

1. 当前用户存在有效个人凭证，使用个人凭证。
2. 当前用户没有个人凭证，只有当连接明确配置 `user_then_tenant_shared` 时，才使用租户共享凭证。
3. 个人凭证已过期、撤销或无效时，严禁静默回退共享凭证。
4. 默认策略为 `user_only`。
5. 本阶段不实现 Service Account。
6. 凭证选择必须在服务端完成，不允许模型传入 credentialId。

## 4.4 凭证安全

业务 Token 和模型 API Key 均采用信封加密。

数据加密可采用 AES-256-GCM。

主密钥通过 KMS 或受控密钥管理机制管理，不将固定主密钥直接写入代码或普通配置。

必须预留：

- 主密钥轮换。
- 密钥版本。
- 加密算法版本。
- 凭证加密上下文。
- 租户和凭证身份绑定。
- 密钥失效和恢复策略。

替换凭证必须：

1. 验证新凭证。
2. 验证成功后切换绑定。
3. 旧凭证按策略撤销或失效。
4. 写入审计记录。

明文凭证仅允许在 Connector（业务 Token）或 Runtime（模型 Key）的可信执行上下文中短暂解密使用。

严禁进入：

- 前端 LocalStorage。
- 普通查询接口返回值。
- 日志。
- 审计记录。
- Prompt。
- Skill。
- Tool Description。
- 模型参数。
- MCP 工具返回值。

---

# 五、Connector 与网络安全

Connector 是凭证注入和外部 HTTP 请求的可信边界。

执行流程：

```text
MCP Client
   ↓
OAuth 2.1 验证
   ↓
可信 TenantContext
   ↓
Tool Registry
   ↓
Tool Execution Engine
   ↓
Connection Resolver
   ↓
Credential Manager
   ↓
Connector
   ↓
目标业务系统
```

Connector 负责：

- Base URL 安全校验。
- HTTP 请求。
- 认证凭证注入。
- Header 白名单。
- 超时控制。
- 响应体限制。
- 重定向检查。
- SSRF 防护。
- 敏感数据脱敏。

## 5.1 SSRF 纵深防御

必须拦截：

- localhost。
- 私有 IP。
- link-local。
- 云元数据地址。
- 非 HTTP(S) 协议。
- 未授权端口。
- 不允许的目标地址。

必须处理：

- DNS rebinding。
- DNS 解析后的实际 IP 校验。
- HTTP 重定向。
- 每次重定向目标复检。
- IPv4 和 IPv6 地址。
- IP 编码和解析歧义。
- 代理和底层 HTTP 客户端行为。

不能只依赖域名白名单。

不能允许模型覆盖 Host、Authorization、Cookie 等受保护 Header。

## 5.2 HTTP 执行保护

- 所有外部请求必须设置超时。
- 限制响应体大小。
- 限制并发。
- 限制请求速率。
- 敏感信息自动脱敏。
- 写操作不得默认自动重试。
- 写操作应支持明确的幂等机制。
- 对重定向默认不自动跟随，或每次重新执行完整安全校验。

---

# 六、工具管理和业务接入

## 6.1 Tool 类型

支持：

1. 平台公共工具。
2. 租户自定义工具。

平台公共工具由平台维护。

租户工具仅在对应租户可见。

租户不能覆盖平台公共工具。

内部 Tool ID 与外部 Tool Name 分离。

## 6.2 工具生命周期

```text
Draft
  ↓
Published
  ↓
Disabled
  ↓
Deprecated
```

支持：

- 草稿。
- 发布。
- 禁用。
- 弃用。
- 版本管理。
- 修改记录。
- 回滚。
- 参数 Schema。
- 执行配置。
- 权限策略。
- 风险等级。
- 操作确认策略。

工具定义、工具发现和工具执行授权分离。

## 6.3 REST API 配置接入

普通 REST API 应尽量不需要开发代码。

管理端配置：

- Tool 名称。
- Tool 描述。
- 所属 Connection。
- HTTP Method。
- API Path。
- Query 参数。
- Header 白名单。
- Body Schema。
- 响应映射。
- 超时时间。
- 只读或写操作。
- 风险等级。
- 是否需要确认。
- 幂等配置。

使用 JSON Schema 描述模型可提交的业务参数。

模型只提交业务参数。

模型不得提交：

- Base URL。
- Authorization。
- Cookie。
- credentialId。
- tenantId。
- userId。

## 6.4 OpenAPI 3.x 导入

支持：

- OpenAPI URL 导入。
- JSON/YAML 文件上传。
- 文档校验。
- API 解析。
- 候选 Tool 生成。
- 参数 Schema 生成。
- API 选择。
- 连接绑定。
- 认证配置。
- 在线测试。
- 审核发布。

导入默认生成 Draft。

禁止自动发布。

导入过程必须限制：

- 文件大小。
- 文档复杂度。
- 解析深度。
- 远程 `$ref`。
- 外部引用 SSRF。
- 危险 API。

## 6.5 Adapter

特殊业务通过 Adapter 实现。

商标业务作为第一个 Adapter。

Adapter 必须使用统一的：

- BusinessConnection。
- CredentialManager。
- Connector。
- Tool Registry。
- ToolExecutionEngine。
- Audit。

不得再单独实现一套业务 Token 管理。

---

# 七、管理端产品需求

## 7.1 管理端技术栈

正式采用：

- Next.js App Router。
- React。
- TypeScript。
- Ant Design。
- TanStack Query。
- Zustand（按需）。
- React Hook Form。
- Zod。
- OpenAPI / TypeScript Contracts。
- Next.js Route Handlers。

管理端页面、SaaS API 和服务端业务模块位于同一个 Next.js 应用中，统一代码仓库、统一依赖管理、统一构建和部署。

### Next.js 服务端能力使用约束

- Server Components 用于适合服务端获取数据和渲染的页面。
- Client Components 仅用于需要浏览器交互、状态或浏览器 API 的界面。
- Route Handlers 提供 SaaS API、BFF 和外部 HTTP 接口。
- Server Actions 仅用于适合的页面交互，不作为绕过业务服务层的捷径。
- 认证、租户上下文和权限必须在服务端验证。
- Route Handler、Server Action 和页面服务端代码必须调用统一应用服务，不得分别实现业务规则。
- 核心业务规则不得依赖 React 组件、Next.js 请求对象或页面生命周期，以便 MCP Server 和 Worker 在授权边界内复用。

管理端必须支持桌面端、平板端和基础移动端适配。

界面默认中文。

所有页面统一处理：

- 加载状态。
- 空状态。
- 错误状态。
- 无权限状态。
- 请求重试。
- 表单校验。
- 操作确认。
- 操作成功反馈。

## 7.2 管理端导航结构

```text
MCP SaaS Platform
│
├── 工作台 Dashboard
│
├── 租户管理 Tenant
│   ├── 租户信息
│   ├── 成员管理
│   └── 角色权限
│
├── 业务连接 Connections
│   ├── 连接列表
│   ├── 新建连接
│   ├── 连接详情
│   ├── 凭证管理
│   └── 连接测试
│
├── 工具管理 Tools
│   ├── 平台公共工具
│   ├── 我的租户工具
│   ├── 工具列表
│   ├── 工具编辑器
│   ├── 工具发布
│   └── 版本管理
│
├── API 接入 API Integration
│   ├── OpenAPI 导入
│   ├── REST API 配置
│   ├── 导入记录
│   └── 接口测试
│
├── 模型配置 Model Providers
│   ├── Provider 列表
│   ├── 新增 Provider
│   ├── API Key 管理
│   └── 模型测试
│
├── MCP 客户端 MCP Clients
│   ├── 客户端列表
│   ├── OAuth 授权
│   ├── Scope 管理
│   ├── 授权记录
│   └── Token 撤销
│
├── Skills 管理 Skills
│   ├── Skill 列表
│   ├── Skill 编辑
│   └── 发布管理
│
├── 审计日志 Audit
│   ├── 工具调用日志
│   ├── 凭证操作日志
│   ├── 管理操作日志
│   └── 安全事件
│
├── 用量统计 Usage
│   ├── 工具调用量
│   ├── 模型 Token 用量
│   ├── 连接使用量
│   └── 存储用量
│
└── 系统设置 Settings
    ├── 基础设置
    ├── 安全策略
    ├── 限流策略
    └── 平台配置
```

## 7.3 Dashboard 工作台

展示：

- 当前租户名称。
- 租户成员数量。
- 业务连接数量。
- 正常连接数量。
- 异常连接数量。
- 已发布工具数量。
- 禁用工具数量。
- MCP 客户端授权数量。
- 今日工具调用量。
- 今日失败调用量。
- 模型 Token 使用量。
- 最近操作记录。
- 最近异常记录。

图表：

- 最近 7 天工具调用趋势。
- 工具调用成功率。
- 各业务连接调用占比。
- 模型 Token 用量趋势。

所有租户统计必须按当前可信 TenantContext 隔离。

## 7.4 租户管理

支持：

- 创建租户。
- 查看租户详情。
- 修改租户名称和描述。
- 查看租户状态。
- 禁用租户。
- 恢复租户。
- 查看成员。
- 邀请成员。
- 撤销邀请。
- 移除成员。
- 修改成员角色。

租户状态：

```text
active
suspended
deleted
```

删除采用受控删除或软删除流程。

不能直接破坏被引用的数据。

成员邀请必须支持过期和撤销。

第一阶段使用固定角色：

- Tenant Owner。
- Tenant Admin。
- Tenant Member。

## 7.5 业务连接管理

连接列表展示：

- 连接名称。
- 业务系统类型。
- 环境。
- Base URL（必要时脱敏）。
- 认证方式。
- 连接状态。
- 已配置凭证数量。
- 已绑定工具数量。
- 最近测试时间。
- 创建时间。

支持搜索、筛选、创建、编辑、禁用、删除和测试。

新建连接字段：

| 字段 | 必填 |
|---|---|
| 连接名称 | 是 |
| 系统类型 | 是 |
| Base URL | 是 |
| 环境 | 是 |
| 认证方式 | 是 |
| 凭证回退策略 | 是 |
| 超时时间 | 是 |
| 状态 | 是 |

连接测试返回：

- 测试成功或失败。
- HTTP 状态。
- 响应时间。
- 安全错误摘要。
- 测试时间。

不得在错误信息中泄露 Token、密码和敏感响应体。

## 7.6 凭证管理

每个连接支持个人凭证管理。

支持：

- 添加 Token。
- 更新 Token。
- 验证 Token。
- 查看凭证状态。
- 撤销 Token。
- 删除 Token。

支持状态：

```text
active
invalid
expired
revoked
pending_validation
```

凭证只显示脱敏摘要。

例如：

```text
Bearer sk_************1234
```

不允许普通接口再次返回完整 Token。

前端不得持久化明文 Token。

个人凭证和租户共享凭证必须明确区分。

## 7.7 REST Tool 编辑器

支持可视化配置：

- Tool 名称。
- Tool 描述。
- 所属 Connection。
- HTTP Method。
- Path。
- Query 参数。
- Header。
- Body Schema。
- 响应映射。
- 超时时间。
- 风险等级。
- 是否只读。
- 是否需要确认。
- 幂等配置。

必须有参数 Schema 预览和在线测试。

## 7.8 OpenAPI 管理

提供向导：

1. 输入文档 URL 或上传文件。
2. 校验 OpenAPI 文档。
3. 解析 API。
4. 展示候选接口。
5. 勾选需要接入的 API。
6. 配置连接和认证。
7. 预览参数 Schema。
8. 在线测试。
9. 保存 Draft。
10. 审核发布。

支持导入记录和失败原因查询。

## 7.9 Tool 管理

工具列表展示：

- Tool 名称。
- 描述。
- 来源。
- 所属连接。
- 当前版本。
- 发布状态。
- 风险等级。
- 最近调用时间。
- 创建人。

支持：

- 新建。
- 编辑。
- 测试。
- 发布。
- 禁用。
- 弃用。
- 查看版本。
- 回滚。

发布前校验 Schema、连接、认证配置、禁止字段、Header 配置和风险控制。

## 7.10 Provider 管理

支持：

- Qwen。
- DeepSeek。
- Claude。
- OpenAI-compatible。

管理端支持：

- 新增 Provider。
- 编辑 Provider。
- API Base URL。
- 模型名称。
- API Key。
- 超时时间。
- 最大 Token。
- Temperature。
- 默认模型。
- 启用或禁用。
- 测试连接。
- 删除配置。

API Key 加密存储。

前端只显示脱敏摘要。

模型配置归 Runtime 管理，MCP Server 不读取模型 API Key。

## 7.11 MCP 客户端管理

展示：

- 客户端名称。
- Client ID。
- 授权状态。
- Scope。
- 授权用户。
- 授权时间。
- 最近访问时间。
- Token 状态。

支持：

- 查看授权记录。
- 查看 Scope。
- 撤销授权。
- 禁用客户端。
- 查看最近访问日志。

敏感 Client Secret 不得明文重复展示。

## 7.12 Skills 管理

支持：

- Skill 列表。
- Skill 详情。
- 编辑。
- 发布。
- 禁用。
- 版本管理。
- 内容预览。
- 变更记录。

Skill 只提供业务说明和使用指导。

禁止包含业务 Token、模型 API Key 和平台内部密钥。

Skill 发布不代表模型自动获得或执行它。

## 7.13 审计日志

覆盖：

- 登录和授权。
- 租户切换。
- 成员管理。
- 连接创建和修改。
- 凭证添加、替换和撤销。
- Tool 创建、修改和发布。
- OpenAPI 导入。
- MCP 工具调用。
- 模型调用。
- 管理员操作。
- 安全事件。

字段：

```text
tenantId
userId
clientId
connectionId
toolId
toolVersion
requestId
status
httpStatus
duration
confirmationStatus
timestamp
```

禁止记录：

- 明文 Token。
- API Key。
- Authorization。
- Cookie。
- 密码。
- 敏感请求体。
- 敏感响应体。

支持按时间、用户、连接、工具、状态和 requestId 查询。

## 7.14 用量统计

本阶段不实现套餐、支付和自动扣费。

但预留：

```text
tenantUsage
toolCallUsage
modelTokenUsage
storageUsage
connectionUsage
quotaPolicy
billingPlanId
```

提供基础用量统计页面。

计费业务逻辑可以在 Next.js 应用中模块化预留，但不得提前建设独立 Billing Service。

## 7.15 系统设置

支持：

- 平台基础信息。
- OIDC 配置。
- OAuth 安全配置。
- 限流策略。
- 请求超时策略。
- 文件上传策略。
- 审计保留策略。
- 安全策略。
- 平台默认配置。

重要安全配置变更必须二次确认并记录审计。

---

# 八、管理端权限矩阵

| 功能 | Platform Admin | Tenant Owner | Tenant Admin | Tenant Member |
|---|---|---|---|---|
| 平台配置 | 是 | 否 | 否 | 否 |
| 租户创建 | 是 | 否 | 否 | 否 |
| 租户信息 | 平台管理 | 管理 | 查看/有限修改 | 查看 |
| 成员管理 | 平台管理 | 是 | 是 | 否 |
| 连接管理 | 受控管理 | 是 | 是 | 查看 |
| 个人凭证 | 不代替用户读取 | 自己 | 自己 | 自己 |
| 租户共享凭证 | 受控管理 | 是 | 按授权 | 否 |
| Tool 管理 | 平台工具 | 是 | 是 | 查看 |
| Tool 发布 | 平台工具 | 是 | 是 | 否 |
| Provider 配置 | 平台默认配置 | 是 | 按授权 | 按策略 |
| MCP 授权管理 | 平台管理 | 是 | 是 | 自己的授权 |
| 审计查询 | 平台级 | 租户级 | 租户级 | 授权范围 |
| 用量统计 | 平台级 | 租户级 | 租户级 | 受限 |

以上是默认权限模型。

实际接口必须执行服务端授权，不能只靠前端隐藏菜单。

---

# 九、数据库设计

第一阶段建议实体：

```text
users
external_identities
tenants
tenant_members
tenant_invitations

business_connections
connection_credentials
user_credential_bindings

model_provider_configs

mcp_clients
oauth_authorizations

tools
tool_versions
tool_publications
openapi_imports

skills
audit_logs

tool_call_usage
model_token_usage
storage_usage
quota_policies
```

规则：

- 所有租户业务表明确 tenant_id。
- 重要唯一约束包含租户维度。
- 敏感凭证加密。
- 数据库迁移版本化。
- 已提交的历史迁移不得随意修改。
- 禁止通过 `SELECT *` 读取敏感业务表。
- 禁止拼接不安全 SQL。
- 所有重要数据操作必须考虑事务、并发和幂等。
- PostgreSQL RLS 必须覆盖租户数据访问。
- 数据库访问必须通过受控 Repository 和事务上下文。
- Next.js、MCP Server 和 Worker 不得各自维护不同版本的数据访问规则。

---

# 十、Runtime 与模型 Provider

Runtime 在业务职责上独立于 MCP Server。

初期 Runtime 作为 Next.js 应用中的服务端模块运行，不要求独立部署。

Runtime 负责：

- Provider 选择。
- 模型 API 调用。
- Agent。
- 多轮对话。
- Tool Calling。
- Streaming。
- 取消。
- 模型错误处理。
- Token 用量统计。

支持：

- Qwen。
- DeepSeek。
- Claude。
- OpenAI-compatible。

各 Provider 必须分别验证：

- Tool Calling。
- 多轮对话。
- JSON Schema。
- Streaming。
- 取消。
- 超时。
- 错误处理。
- Token 用量。

不得宣称不同 Provider 行为完全一致。

模型 API Key 由用户自行提供，使用加密存储。

Runtime 不读取业务 Token。

MCP Server 不读取模型 API Key。

Runtime 需要调用业务工具时，必须通过受控工具执行接口和可信 TenantContext 进行授权，不得直接读取业务凭证。

---

# 十一、文件与后台任务

保留现有文件上传能力。

后续统一支持：

- 文件上传。
- 文件元信息。
- 文件生命周期。
- 任务创建。
- 任务状态。
- 异步任务。
- 任务取消。
- 任务结果。
- 任务审计。

文件和任务必须按租户隔离。

文件访问必须验证租户权限。

对象存储通过统一 ObjectStorage 接口接入，生产可配置阿里云 OSS、AWS S3 或 Cloudflare R2 Provider。

## 11.1 任务管理与执行边界

任务管理属于 Next.js SaaS 应用中的业务模块。

Next.js 负责：

- 创建任务。
- 查询任务。
- 取消任务。
- 查询任务状态。
- 查询任务结果。
- 任务权限校验。
- 任务审计。
- 队列投递。

Worker 负责：

- 消费队列任务。
- 执行耗时任务。
- 定时任务。
- 批量任务。
- 失败重试。
- 任务超时控制。
- 任务结果回写。

执行流程：

```text
用户
  ↓
Next.js SaaS API
  ↓
任务模块
  ↓
PostgreSQL 创建任务记录
  ↓
Redis / 可靠消息队列
  ↓
Worker 消费任务
  ↓
执行任务
  ↓
更新任务状态和结果
  ↓
用户通过 Next.js API 查询结果
```

必须实现：

- 任务状态机。
- 幂等任务标识。
- 最大重试次数。
- 退避重试策略。
- 失败任务记录。
- 死信或人工处理机制。
- 任务超时。
- 任务取消。
- 任务执行审计。

不得在 Next.js HTTP 请求中直接执行长时间任务。

Worker 可以作为独立后台进程运行，但初期不要求建设独立任务微服务。

---

# 十二、审计、可观测性和运维

要求：

- 结构化日志。
- Request ID。
- Trace ID。
- 请求耗时。
- MCP 工具调用统计。
- Provider 调用统计。
- 数据库连接监控。
- Redis 监控。
- 外部业务系统错误率。
- 队列积压。
- 任务失败告警。
- 限流和降级。

必须具备：

- PostgreSQL 备份。
- Redis 恢复策略。
- S3 生命周期。
- 审计保留策略。
- 凭证轮换机制。
- 数据导出和删除机制。
- 运行状态健康检查。

日志和审计必须自动脱敏。

## 12.1 部署与运维原则

初期部署两个核心应用：

```text
部署单元一：
Next.js SaaS 应用
├── 管理平台
├── SaaS API
├── BFF
├── 用户和租户模块
├── 连接和凭证模块
├── 工具管理模块
├── Provider 和 Runtime 模块
├── 计费和用量模块
└── 任务管理模块

部署单元二：
MCP Server
├── MCP 协议
├── Tools
├── Resources
├── Prompts
├── MCP OAuth 资源访问
└── 工具调用入口
```

后台 Worker 根据运行环境启动：

```text
Worker 进程
├── 队列消费者
├── OpenAPI 导入
├── 批量处理
├── 文件处理
└── 定时任务
```

Worker 可以独立进程运行，但与 Next.js 应用共用代码和版本。

初期不要求将以下模块拆成独立微服务：

- SaaS API。
- Billing Service。
- Usage Service。
- Runtime Service。
- Task Service。
- User Service。
- Tenant Service。

未来只有在性能、资源隔离、故障隔离或团队协作确有需要时，才考虑拆分。

拆分前必须完成架构评估、服务边界定义、接口契约、数据一致性设计和迁移计划。

---

# 十三、PR 开发路线

所有开发使用 Feature Branch + PR。

不得未经授权直接在 main 提交。

每个 PR：

1. 检查最新 main。
2. 检查当前工作区和用户已有修改。
3. 创建独立 Feature Branch。
4. 严格控制 PR 范围。
5. 所有新增代码包含充分中文注释。
6. 同步更新 `docs/MCP_GUIDE.md`。
7. 添加自动化测试。
8. 执行类型检查。
9. 执行构建。
10. 执行完整测试。
11. 执行依赖安全检查。
12. 创建 PR。
13. CI 通过后再合并。

## PR #3：核心领域契约

标题：

`feat(core): establish SaaS core domain contracts`

范围：

- TenantContext。
- TenantContextFactory。
- CredentialManager。
- CredentialPolicy。
- BusinessConnection。
- Connector。
- ToolRegistry。
- ToolExecutionEngine。
- CoreError。

实现领域接口、Mock 和测试。

覆盖：

- user_first 禁止失效回退。
- 高风险工具无确认时拒绝。
- 跨租户上下文拦截。
- ResolvedCredential 防序列化泄漏。
- 不可信模型参数拦截。

不实现真实数据库、真实 OIDC/OAuth、KMS、真实 HTTP 和管理端。

## PR #4：数据库和 PostgreSQL RLS

标题：

`feat(db): add PostgreSQL schema and tenant RLS isolation`

范围：

- PostgreSQL Schema。
- Drizzle ORM。
- 版本化迁移。
- Repository。
- RLS。
- `withTenantContext`。
- `SET LOCAL`。
- 连接池隔离。
- 跨租户集成测试。

## PR #5：OIDC 与 OAuth 2.1

标题：

`feat(auth): implement OIDC identity mapping and OAuth 2.1 with PKCE`

范围：

- OIDC 接入。
- issuer + subject 映射。
- 租户成员校验。
- Mock OIDC。
- OAuth 2.1。
- PKCE。
- Scope。
- Token 过期与撤销。
- Refresh Token 安全轮换。
- Well-Known 元数据发现。

## PR #6：连接和凭证管理

标题：

`feat(credentials): implement multi-connection and encrypted credential manager`

范围：

- 多业务连接 CRUD。
- 凭证信封加密。
- 凭证验证。
- 凭证更新。
- 凭证撤销。
- user_first 策略。
- 密钥版本与轮换预留。

## PR #7：Connector 网络安全

标题：

`feat(connector): implement secure HTTP connector with SSRF protection`

范围：

- HTTP Connector。
- 凭证注入。
- Header 白名单。
- SSRF 防护。
- DNS rebinding。
- 重定向复检。
- 超时。
- 响应体限制。
- 写操作幂等。

## PR #8：REST Tool 引擎

标题：

`feat(tools): implement REST tool registry and execution engine`

范围：

- 平台公共工具。
- 租户自定义工具。
- 命名空间隔离。
- JSON Schema。
- 工具生命周期。
- 版本快照。
- 回滚。
- 风险等级。
- 操作确认。
- 审计。

## PR #9：OpenAPI 导入

标题：

`feat(openapi): implement safe OpenAPI 3.x import`

范围：

- OpenAPI 3.x JSON/YAML。
- URL 拉取。
- 文件上传。
- 安全解析。
- `$ref` 校验。
- 候选 Tool 生成。
- Draft 审核和发布。

## PR #10：Next.js 管理端与 SaaS 应用基础工程

标题：

`feat(web): scaffold Next.js SaaS app with OIDC auth`

范围：

- Next.js App Router + React + TypeScript。
- Ant Design。
- Next.js 页面、布局和 Route Handlers。
- TanStack Query。
- Zustand（按需）。
- API Contracts / API Client。
- OIDC 登录跳转和服务端会话处理。
- 多租户切换。
- 基础布局。
- 服务端权限校验。
- 全局错误、加载、空状态。
- 模块化目录和应用服务调用规范。
- Next.js 应用构建、启动和 Docker 部署。

不得同时创建独立 Admin API 部署项目。

SaaS API 必须随 Next.js 应用统一启动。

## PR #11：Dashboard、租户与连接管理

标题：

`feat(web): implement dashboard tenant connections and credentials`

范围：

- Dashboard。
- 租户信息。
- 成员邀请。
- 角色管理。
- 连接 CRUD。
- 连接测试。
- 个人和共享凭证管理。

## PR #12：Tool 和 OpenAPI 管理端

标题：

`feat(web): implement tool editor and OpenAPI import UI`

范围：

- REST Tool 编辑器。
- JSON Schema 编辑。
- 风险等级。
- 确认策略。
- 在线测试。
- Tool 版本。
- 发布与回滚。
- OpenAPI 导入向导。

## PR #13：BYOK Provider 管理

标题：

`feat(runtime): implement BYOK provider management`

范围：

- Provider 配置。
- API Key 加密存储。
- 模型测试。
- 默认模型设置。
- Next.js 应用内 Runtime 模块。
- 模型调用。
- Tool Calling。
- Streaming 和取消。
- 用量统计。

不新增独立 Runtime 微服务部署单元。

## PR #14：MCP 客户端和审计管理

标题：

`feat(audit): implement OAuth client management and audit viewer`

范围：

- MCP 客户端管理。
- OAuth 授权记录。
- Scope 管理。
- 授权撤销。
- 审计日志查询。
- 安全事件查询。

## PR #15：Skills、用量和运维

标题：

`feat(ops): implement Skills usage analytics and rate limiting`

范围：

- Skills 编辑。
- Skills 版本和发布。
- 用量统计。
- Redis 租户限流。
- 配额预留。
- 系统设置。
- 监控指标。

## 商标 Adapter 迁移要求

SaaS 商标业务应保留现有商标仓库能力，并接入统一 Adapter、Business Connection、凭证解析、ToolExecutionService、审计和错误处理边界。业务系统继续负责最终业务角色与数据权限；平台不得把 SaaS 租户角色映射为商标仓库授权，也不得让模型提供上游身份、Base URL 或认证凭证。

商标导入的具体输入、文件读取、凭证范围、高风险确认、Connector 限制和幂等语义，以 `docs/TECHNICAL-DESIGN.md` 第 25 节及 [ADR-017](./ADR/ADR-017-trademark-adapter.md) 为准。独立本地模式继续兼容既有 `import_trademark_excel` 流程。

**实现与验收状态：** 本要求已由 EXT-01 / PR #63 合并实现。代码验收已完成；真实商标仓库凭证、租户级上游身份映射及上游是否遵守 `Idempotency-Key`，仍需真实业务环境联调。当前测试证据和未完成项以 `docs/DEVELOPMENT-PLAN.md` 的 EXT-01 条目为准。

每个 PR 必须独立验收，不能为了完成后续任务而跳过前置安全能力。

---

# 十四、全局验收标准

## 14.1 工程验收

- 单仓库。
- Bun Workspaces，统一使用 bun.lock。
- Next.js 管理端与 SaaS API 作为一个应用统一构建和部署。
- MCP Server 独立构建和部署。
- Runtime 作为 Next.js 应用内模块运行，不要求独立部署。
- 后台 Worker 与 web 共用代码和版本。
- Worker 按任务执行需要运行后台进程，不强制拆分为独立微服务。
- 共用领域核心。
- 不重复实现权限和凭证规则。
- 不破坏现有 MCP 功能。

## 14.2 管理端验收

- Next.js App Router。
- OIDC 登录。
- 多租户切换。
- 租户管理。
- 成员管理。
- 业务连接管理。
- 个人凭证管理。
- 连接测试。
- REST Tool 配置。
- OpenAPI 导入。
- Tool 发布。
- Provider 配置。
- MCP 客户端管理。
- Skills 管理。
- 审计查询。
- 用量统计。
- 系统设置。

每个页面都必须有加载、空数据、错误和无权限状态。

管理端页面、SaaS API 和业务模块必须统一构建和部署，不得为了业务模块而提前拆分多个后端微服务。

## 14.3 安全验收

- 跨租户访问默认拒绝。
- RLS 有效。
- 连接池不会串租户。
- 模型不能指定 tenantId、userId、credentialId。
- 业务 Token 不进入模型上下文。
- API Key 不进入 MCP Server。
- 凭证不明文存储。
- 凭证不明文返回。
- 个人凭证失效不回退共享凭证。
- SSRF 测试通过。
- DNS rebinding 测试通过。
- 重定向测试通过。
- Header 注入测试通过。
- 写操作幂等测试通过。
- 敏感日志扫描通过。

## 14.4 测试和交付报告

每次 PR 必须明确报告：

- TypeScript 类型检查。
- Build。
- 单元测试。
- 集成测试。
- 安全测试。
- 依赖安全审计使用与 Bun 工程流程兼容的审计工具，并在 CI 中固定执行。
- CI 状态。

Mock 测试与真实 API E2E 必须分开报告。

未实际调用真实 Qwen、DeepSeek、Claude API，不得宣称真实模型 E2E 已通过。

未实际合并 PR，不得宣称已经合并。

---

# 十五、版本和决策变更规则

V2.7 是当前唯一有效的总体架构与管理端需求基线。

V2.5 中与 V2.6 冲突的技术决策，以 V2.6 为准。

旧版 V2.3、V2.4 中未被 V2.6 保留的冲突性技术决策不再作为开发依据。

后续新增需求：

1. 先确认是否改变现有架构决策。
2. 影响数据库、身份、凭证、安全边界时，必须更新架构文档。
3. 影响管理端页面和交互时，必须更新管理端需求。
4. 影响开发流程时，必须更新 PR 规格。
5. 代码变更必须同步更新 `docs/MCP_GUIDE.md`。

禁止通过局部实现悄悄改变已经确认的安全和架构规则。

## 15.1 架构拆分决策规则

初期采用模块化单体，不提前拆分微服务。

以下模块默认属于 Next.js SaaS 应用：

- 用户管理。
- 租户管理。
- 身份和权限。
- 业务连接。
- 凭证管理。
- API Key 管理。
- 工具管理。
- OpenAPI 导入管理。
- Provider 管理。
- 模型 Runtime。
- 计费业务逻辑。
- 用量统计。
- 任务管理。
- 审计。
- 系统设置。

MCP Server 保持独立部署。

Worker 可以作为独立后台进程运行，但不等于独立业务微服务。

未来如需拆分某个业务模块，必须先满足：

1. 有明确的性能或资源隔离需求。
2. 有明确的故障隔离或团队协作需求。
3. 定义清楚服务职责和数据边界。
4. 定义稳定的内部 API 或事件契约。
5. 设计事务、一致性、幂等和重试策略。
6. 完成权限和凭证边界评估。
7. 完成部署、监控和回滚方案。
8. 更新架构文档并经过确认。

不得仅因为某个模块有独立目录，就将其认定为独立微服务。

---

# 十六、最终架构结论

**一个 GitHub 仓库。**

**一套共享领域核心和统一契约。**

**一个 Next.js 应用：管理端 + SaaS API + BFF + 用户/租户/权限 + 连接/凭证 + 工具管理 + 计费/用量 + 模型 Runtime + 任务管理。**

**一个独立部署的 MCP Server。**

**一套按需运行的后台 Worker：与 Next.js 应用共用代码、业务模块和版本，不作为初期必须独立部署的微服务。**

**一套多租户业务连接和凭证管理体系。**

**一套 REST + OpenAPI + Adapter 通用业务接入体系。**

**一套标准 OIDC + OAuth 2.1 身份授权体系。**

**一套可扩展的审计、用量和运营管理能力。**

初期采用：

**模块化单体（Modular Monolith）+ 独立 MCP Server。**

Next.js 负责管理平台和 SaaS 业务后端。

MCP Server 专注 MCP 协议接入与工具调用入口。

计费、用户管理、SaaS API、模型 Runtime 和任务管理均先作为清晰分层的业务模块，不提前拆成多个独立微服务。

后台任务通过队列和 Worker 异步执行，避免长任务依赖 HTTP 请求生命周期。

Worker 可以独立进程运行，但初期与 Next.js 共用仓库、业务模块、版本和部署交付流程，不要求单独建设和维护一套微服务。

只有在性能瓶颈、资源隔离、故障隔离或团队协作确有需要，并经过架构评估后，才允许将计费、Runtime、Worker 等模块拆分为独立部署单元。

拆分时必须继续复用领域契约和安全规则，不得复制业务逻辑。

以 Node.js 24 + TypeScript + Bun 为目标工程基线，管理端采用 Next.js App Router，渐进建设公共 SaaS MCP 平台。

不为技术栈迁移而迁移。

不提前拆微服务。

不破坏现有业务能力。

**V2.7 是后续所有 PR 开发任务、测试和验收的统一依据。**

---

# 十七、V2.7 已确认架构决策补充

V2.7 在保留 V2.6 产品范围、技术栈方向和安全红线的基础上，正式补充以下已确认决策。若本节与 V2.6 原有未明确细化的描述存在差异，以本节作为最新明确决策。

## 17.1 MCP Server 与 Web 执行边界

- MCP Server 通过私有内部 API 调用 Next.js Web 应用服务。
- 内部 API 只允许 MCP Server 服务身份访问，采用 mTLS 或短期、限定 Audience 的服务签名令牌，并防止重放。
- Web 必须验证内部服务身份，重新检查 OAuth 授权、租户成员关系和撤销状态，再构造可信 TenantContext。
- MCP Server 不直连数据库、Redis、KMS、S3，不读取业务 Token 或模型 Provider Key。
- 内部 API 不接受模型自由指定 tenantId、userId、credentialId、Base URL 或 Authorization。

## 17.2 Runtime 工具执行边界

- Runtime 作为 Next.js 应用内模块运行。
- Runtime 需要执行工具时，直接调用统一 ToolExecutionService/Application Service，不通过 MCP Server 或内部 HTTP API 绕行。
- Runtime 与 MCP Server 必须复用相同的工具授权、参数校验、凭证选择、Connector、确认策略和审计规则。
- Runtime 不读取业务系统 Token；业务 Token 只在 Connector 可信执行路径短暂使用。

## 17.3 后台任务队列

- 队列技术正式采用 Redis + BullMQ。
- PostgreSQL 保存任务业务记录、任务尝试、幂等记录和 Outbox Event，是业务任务状态的权威来源。
- Redis/BullMQ 负责任务调度、投递、延迟、并发和消费。
- Worker 与 Web 共用仓库、领域模块、数据模型和版本，可作为独立后台进程运行，不作为初期业务微服务。
- Worker 是受信任服务端进程，可按任务需要访问 PostgreSQL、Redis、S3 或 KMS；权限必须最小化，不能获得与 Web 相同的无差别权限。
- Worker 必须从数据库任务记录验证租户归属并重建可信上下文，不信任队列消息中的 tenantId。
- 采用 Outbox 防止数据库任务记录与队列投递不一致；任务处理器必须幂等。

## 17.4 BYOK 模型凭证归属与回退

- 模型 Provider 凭证支持个人 Key 和租户共享 Key。
- 当前用户个人 Key 有效时优先使用个人 Key。
- 只有个人 Key 不存在，且租户明确允许共享 Key 回退时，才使用租户共享 Key。
- 个人 Key 已过期、撤销、无效或验证失败时，不允许静默回退共享 Key。
- 业务系统 Token 与模型 Provider API Key 必须分别存储、分别授权、分别加密和分别执行；不得混用凭证解析器。
- Runtime 通过 ProviderCredentialResolver 获取短时执行凭证句柄；密钥不得进入模型上下文、日志、审计或 MCP Server。

## 17.5 身份平台

- 优先由同一个成熟身份平台承担 OIDC 身份认证和 MCP OAuth Authorization Server 能力。
- OIDC ID Token 不得直接作为 MCP Access Token。
- 必须验证该身份平台满足 MCP Authorization、Protected Resource Metadata、Authorization Server Metadata、Audience、Scope、PKCE、客户端注册、撤销和 Refresh Token 轮换要求。
- 只有当同一身份平台缺少必需能力时，才评估独立 OAuth Authorization Server。
- 身份唯一映射仍使用 issuer + subject。

## 17.6 版本与实施验证

- Node.js 24 是唯一目标运行时基线；当前仓库 Docker/CI 的实际版本仍需在独立工程迁移 PR 中更新和验证，不保留 Node.js 22 过渡基线。
- Bun 是唯一目标包管理和脚本工具，统一 Bun Workspaces 与 bun.lock；当前仓库仍需在独立工程迁移 PR 中清理 npm 安装流程。
- PostgreSQL、Drizzle、Redis、BullMQ、KMS 和 OSS/S3/R2 Provider 均为目标技术选型；未完成实现和测试前不代表当前仓库已经具备这些能力。


## 数据库与 API 契约补充规范（V2.7 文档修订）

### 数据库约束

- PostgreSQL Schema **禁止创建物理外键约束**，包括普通外键和复合外键。
- 表间关系通过 UUID 引用字段表达，由 Application Service 在事务中校验记录存在、租户归属、资源状态和操作者权限。
- 使用主键、唯一/部分唯一索引、NOT NULL、单行 CHECK、RLS、事务、并发控制和一致性巡检保障数据完整性。
- 所有数据库表必须有中文表注释，所有字段必须有中文字段注释；Drizzle Schema 和 Migration 必须同步维护 PostgreSQL COMMENT，缺失注释属于数据库 PR 阻断项。
- 具体规范以 `docs/DATABASE-DESIGN.md` 和 ADR-005 为准。

### API 契约

- API 路由清单不等于完整接口设计。每个进入开发的接口必须定义完整请求参数、字段类型/必填/校验规则、认证与权限、成功响应结构、错误码和 HTTP 状态。
- 以 OpenAPI 3.x 作为机器可读契约，配套 Zod、TypeScript Contracts、契约测试。
- 具体规范与示例以 `docs/API-DESIGN.md` 为准。
