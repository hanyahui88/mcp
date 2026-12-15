# MCP SaaS 通用接入平台开发任务计划

- 规划版本：V1.0
- 规划基线：`docs/SPEC.md` V2.7、`docs/TECHNICAL-DESIGN.md` V2.7、`docs/DATABASE-DESIGN.md`、`docs/API-DESIGN.md`
- 维护分支：`main`
- 适用仓库：`hanyahui88/mcp`
- 计划状态：已确认；按 `main` 分支实际交付持续维护
- 状态说明：本文件中的任务状态描述任务当前交付状态；规划本身不代表代码已实现或验收。

## 一、规划约束

1. 先完成 Node.js 24 + Bun 工程基线，再引入 SaaS 目标基础设施和业务模块。
2. 渐进式演进现有 MCP Server、Runtime、Skills、文件上传和商标导入能力；禁止为了匹配目标目录而一次性机械搬迁。
3. 目标架构为 Next.js 模块化单体 + 独立 MCP Server + 同版本 Worker；Runtime 直接调用统一 ToolExecutionService。
4. PostgreSQL + Drizzle 是业务主数据层；禁止物理外键；每张表和每个字段必须有准确中文 COMMENT；租户数据采用 Repository 条件与 RLS 双重隔离。
5. Redis + BullMQ 负责调度与投递；PostgreSQL 任务记录、尝试、幂等记录和 Outbox 是权威状态源。
6. 对象存储通过 ObjectStorage Port 适配阿里云 OSS、AWS S3、Cloudflare R2；Provider 凭证由 Secret Manager/KMS 管理。
7. OIDC 身份以 `issuer + subject` 映射；MCP Client 使用 OAuth 2.1 Authorization Code + PKCE。不得自行实现未经评估的身份平台。
8. 业务系统负责最终业务授权；平台不复制 ERP/CRM/OA 的业务角色和数据权限。
9. 业务 Token 和模型 Provider Key 不得进入模型上下文、Tool 参数、日志、审计正文或 MCP 返回值；个人凭证失效时不得静默回退共享凭证。
10. 所有任务默认待开始。只有实现、测试和验收证据齐全后才能改为“已完成并通过验收”。

## 二、初始规划基线与历史差距

> 本节记录 V1.0 计划初始编制时的仓库情况，仅作历史背景，不代表当前 `main` 状态。当前实现与缺口以各任务条目的“当前状态/当前边界”和 `main` 分支代码为准。

### 计划初始编制时已存在（历史记录）

- 根目录：`package.json`、`bun.lock`、`Dockerfile`、`.env.example`、`tsconfig.json`。
- MCP/Runtime：`src/index.ts`、`src/mcp-server.ts`、`src/runtime/*`、`src/providers/*`。
- 其他能力：`src/skills/runtime.ts`、`src/file-storage.ts`、`src/token-storage.ts`、`src/warehouse-client.ts`。
- 测试：`tests/*`，覆盖 MCP、Runtime、Provider、文件上传/存储等现有能力。
- CI：`.github/workflows/node-ci.yml`。

### 计划初始编制时的差距（历史记录，不代表当前状态）

- 当前 `package.json` 的 Node engines 仍为 `>=22`；Docker 和 CI 仍使用 Node 22、npm 流程。虽然仓库已有 `bun.lock`，但尚未统一为 Bun 安装、脚本和 CI。
- 尚不存在目标目录 `apps/web`、`apps/mcp-server`、`workers`、`packages/*`。
- 尚无 PostgreSQL/Drizzle Schema、迁移、Repository、RLS 实现。
- 尚无 Redis/BullMQ、Outbox 和正式 Worker。
- 尚无 SaaS OIDC/OAuth 授权、租户身份/成员/角色模块和凭证信封加密实现。
- 尚无 SaaS 管理端、REST Tool 配置执行引擎、OpenAPI 导入管理流程。
- 当前仓库中的文件存储、Token 存储和商标业务能力需要先做行为盘点，再逐步接入目标抽象。

> 目标目录仅作为迁移方向。具体文件路径在各任务启动前，根据当时 main 分支结构确认；以下路径为建议路径，不是已存在文件的声明。

## 三、任务状态定义

- [ ] 待开始
- [进行中] 正在开发
- [待验证] 已实现但尚未完成验证
- [x] 已完成并通过验收
- [阻塞] 存在未解决问题

任务依赖使用任务编号表示；“无”表示可独立启动。每项任务的状态以该任务条目的“当前状态”为准，不再假设所有任务统一处于待开始状态。

## 四、任务清单

### A. 工程基础设施与架构基础

#### INF-01：Node.js 24 与 Bun 工程基线

- **任务目标：** 将本地、CI、Docker 和脚本统一到 Node.js 24 + Bun。
- **具体实现范围：** 更新 engines；统一 Bun Workspaces、Bun scripts 和 `bun.lock`；清除 npm 安装/CI 路径及多余锁文件；同步开发说明。
- **涉及文件或模块：** `package.json`、`bun.lock`、`Dockerfile`、`.github/workflows/node-ci.yml`、`.gitignore`、开发文档。
- **前置依赖：** 无。
- **实现要求：** Node.js 24 是唯一运行时基线，不保留 Node 22 过渡版本；Bun 是唯一包管理和脚本执行工具；不得在本任务引入 PostgreSQL/Drizzle 等后续业务基础设施。
- **验收标准：** 本地和 CI 使用 Node 24；干净环境可执行 `bun install --frozen-lockfile`；Docker build 成功；仓库只维护 `bun.lock`；原有 MCP/Runtime 启动行为不回退。
- **测试要求：** Bun 安装、构建、现有测试、Docker 构建和 CI 全流程。
- **前置依赖任务：** 无。
- **当前状态：** [x] 已完成并通过验收（PR #6 已合并；CI Run #152 全部通过）

#### INF-02：单仓库 Workspace 与应用边界搭建

- **任务目标：** 建立可渐进迁移的 Web、MCP Server、共享包和 Worker 工程边界。
- **具体实现范围：** 建立 Bun Workspace；定义应用入口、共享包依赖规则、构建脚本和开发启动方式；先迁移/适配现有 MCP Server，不做无必要重写。
- **涉及文件或模块：** 根 `package.json`；建议目录 `apps/web`、`apps/mcp-server`、`packages/core`、`packages/contracts`、`packages/config`、`workers`。
- **前置依赖：** INF-01。
- **实现要求：** Domain Core 不依赖 Next.js/Express/BullMQ/Drizzle；应用入口依赖 Application Services；基础设施通过 Ports/Adapters 接入；旧功能行为保持兼容。
- **验收标准：** Workspace 可独立安装、构建和启动目标应用；模块依赖边界可通过 lint/依赖检查约束；现有 MCP 服务和 Runtime 能力有迁移映射及回归证据。
- **测试要求：** Workspace 构建、模块导入边界检查、现有 MCP Smoke Test 和 Runtime 回归测试。
- **前置依赖任务：** INF-01。
- **当前状态：** [x] 已完成并合并（PR #7，Squash Merge：`cae7de43ae310465fc3152565f3064282eeac010`）。

#### INF-03：统一配置、日志、错误与可观测性基础

- **任务目标：** 为 Web、MCP Server、Worker 建立一致的运行配置与可诊断能力。
- **具体实现范围：** 配置 Schema/启动校验、Pino 结构化日志、OpenTelemetry Server Span/OTLP Trace 导出、W3C trace 传递、错误码映射、健康检查和敏感字段脱敏。
- **涉及文件或模块：** 建议 `packages/config`、`packages/observability`、`packages/contracts`；现有 `src/config.ts`。
- **前置依赖：** INF-02。
- **实现要求：** 配置缺失时启动失败并给出安全错误；日志不得记录 Token、API Key、Cookie、密文或敏感请求正文；外部 I/O 必须有超时。
- **验收标准：** Web/MCP/Worker 使用统一配置、Pino 日志和 OpenTelemetry 契约；HTTP 入口创建 Server Span 并支持 OTLP 导出；健康检查区分存活和就绪；敏感字段脱敏测试通过。
- **测试要求：** 配置非法/缺失测试、日志脱敏测试、requestId 贯穿测试、健康检查测试。
- **前置依赖任务：** INF-02。
- **当前状态：** [x] 已完成并合并（PR #8，Squash Merge：`d6870d27532362c6c5a29078da98618ae71480d5`）。

#### INF-04：CI 质量门禁与依赖安全检查

- **任务目标：** 建立覆盖 Workspace、类型、测试、安全和迁移规范的持续集成门禁。
- **具体实现范围：** 类型检查、Lint、单元/集成测试、依赖漏洞报告、构建矩阵；后续增加 DB 注释覆盖和迁移检查。
- **涉及文件或模块：** `.github/workflows/*`、根脚本、测试配置。
- **前置依赖：** INF-01、INF-02。
- **实现要求：** 不得通过跳过测试、弱化规则或忽略漏洞来获得绿色 CI；按阶段启用门禁，避免在 DB 尚未加入时执行无意义检查。
- **验收标准：** PR 自动执行约定检查；失败可阻止合并；报告可追溯到提交。
- **测试要求：** 使用故意失败的样例验证门禁确实失败；验证正常分支通过。
- **前置依赖任务：** INF-01、INF-02。
- **当前状态：** [x] 已完成并合并（PR #9，Squash Merge：be93637060f54e0455ffa53d86019144eb090556）。`Required CI Gate` 已通过；main 分支保护规则已由项目维护者配置。

### B. 数据库与持久化

#### DB-01：PostgreSQL 连接层与 Drizzle 基础

- **任务目标：** 建立 PostgreSQL 访问、Drizzle Schema 装配和迁移执行基础。
- **具体实现范围：** 驱动、连接池、环境配置、Drizzle 初始化、迁移命令、测试数据库策略。
- **涉及文件或模块：** 建议 `packages/database/src/client.ts`、`drizzle.config.ts`、`packages/database/migrations/`。
- **前置依赖：** INF-02、INF-03。
- **实现要求：** PostgreSQL 为权威数据源；迁移版本化；连接池参数明确；不创建任何物理外键；迁移不可修改已提交版本。
- **验收标准：** 可从空库迁移到最新版本；连接失败有明确错误；测试环境可创建/清理数据库。
- **测试要求：** 连接、事务、迁移正向执行与失败回滚测试。
- **前置依赖任务：** INF-02、INF-03。
- **当前状态：** [x] 已完成并合并（PR #10，Squash Merge：5a67739ae2246b56b3c98f8ac6758ba9d91e790b）。Required CI Gate 全部通过；26 项测试通过。

#### DB-02：核心身份、租户与成员数据模型

- **任务目标：** 落地用户、外部身份、租户、成员和邀请的数据结构。
- **具体实现范围：** users、external_identities、tenants、tenant_members、tenant_invitations 及索引/唯一约束。
- **涉及文件或模块：** `packages/database/schema/identity.ts`、相关 migrations；与 `identity`、`tenant` 模块契约对齐。
- **前置依赖：** DB-01。
- **实现要求：** 身份唯一键为 issuer + subject；不以 email 作为身份主键；禁止物理外键；每张表和每列均有准确中文 COMMENT。
- **验收标准：** Schema、Migration、注释和文档一致；重复身份、重复成员等约束符合设计。
- **测试要求：** Schema 约束、唯一索引、中文注释覆盖率、升级迁移测试。
- **前置依赖任务：** DB-01。
- **当前状态：** [x] 已完成并合并（PR #11，Squash Merge：`82a7da28b3fe4be182e307313b5fd85957226035`）。

#### DB-03：租户 RLS、事务上下文与无外键完整性机制

- **任务目标：** 建立可信租户数据库上下文和数据库层隔离。
- **具体实现范围：** `withTenantContext` 事务包装器、SET LOCAL、RLS Policy、FORCE RLS 评估、复合唯一索引、应用层关联校验和孤儿记录巡检。
- **涉及文件或模块：** `packages/database/tenant-context.ts`、`packages/database/rls/`、migrations、DB 集成测试。
- **前置依赖：** DB-02。
- **实现要求：** RLS 默认拒绝；应用角色不得 BYPASSRLS；禁止连接级 SET；不能只依赖 Repository 的 tenant 条件；任何关联均不得通过物理外键实现。
- **验收标准：** 不同租户无法读写彼此数据；事务提交/回滚后上下文失效；连接池复用无串租户；关联完整性异常可发现。
- **测试要求：** 跨租户读写、并发、连接池复用、缺失 TenantContext、孤儿记录检测。
- **前置依赖任务：** DB-02。
- **当前状态：** [x] 已完成并合并（PR #12，Squash Merge：`ced36d800f51a94409cf02383baa113740d7a8dc`；Required CI Gate 及 7 项检查全部通过）。

#### DB-04：SaaS 核心业务 Schema 与 Repository

- **任务目标：** 建立连接、凭证、Provider、MCP 授权、Tool、任务、文件、审计和用量等数据模型。
- **具体实现范围：** 按数据库设计分组交付 Schema、索引、中文注释、Repository 和事务化关联校验；不一次性把所有业务逻辑塞入 DB 包。
- **涉及文件或模块：** `packages/database/schema/*`、`packages/database/repositories/*`、migrations。
- **前置依赖：** DB-03；各业务模块契约评审。
- **实现要求：** 严格无物理外键；所有字段中文注释；租户业务表 tenant_id + RLS；平台全局数据明确 owner_scope；敏感凭证只存密文和必要元数据。
- **验收标准：** 所有已批准核心表均有 Schema、Migration、中文 COMMENT、索引和 Repository；数据库注释检查纳入 CI。
- **测试要求：** Repository 单测/集成测试、RLS 测试、约束测试、迁移升级/回滚演练。
- **前置依赖任务：** DB-03。
- **当前状态：** [x] 已完成并合并（PR #13，Squash Merge：`e4fad71ae2eeb40302de7ffbe3af37b5998a18ce`；Required CI Gate / Run #48508519299 全部通过）。交付 23 张表、2 份迁移、12 个 Repository、全字段中文 COMMENT、无物理外键、租户 RLS、平台公共 Tool/MCP Client 只读策略及全量逻辑引用巡检。

#### DB-05：现有数据盘点、迁移与回滚方案

- **任务目标：** 在 SaaS 数据结构接入前保护现有文件、Token 和商标业务数据。
- **具体实现范围：** 盘点当前本地/文件/Token 存储格式与数据量；定义迁移映射、备份、增量同步、校验、切换和回滚。
- **涉及文件或模块：** `apps/mcp-server/src/file-storage.ts`、`apps/mcp-server/src/token-storage.ts`、`apps/mcp-server/src/warehouse-client.ts`、`packages/config/src/index.ts`；`docs/DB-05-MIGRATION-PLAN.md` 和后续经评审批准的迁移工具。
- **前置依赖：** DB-04；INF-03。
- **实现要求：** 不推测现有数据格式；先只读盘点；迁移可重复执行且有检查点；禁止明文导出凭证；切换失败可恢复旧路径。
- **验收标准：** 数据映射、数量/校验和核对、差异报告、备份恢复和回滚步骤经评审；迁移结果可追踪。
- **测试要求：** 小样本演练、重复执行、部分失败恢复、校验失败阻断切换、备份恢复演练。
- **前置依赖任务：** DB-04。
- **当前状态：** [进行中] 开发阶段代码盘点、迁移/回滚方案、启动清理风险修复和离线快照盘点工具已完成并通过 CI（PR #15、#17）。真实环境实物盘点、归属确认、备份恢复演练、小样本迁移和业务/运维评审属于部署阶段门禁，暂不阻塞后续开发。详见 `docs/DB-05-MIGRATION-PLAN.md`。

### C. 后端核心业务模块

#### BE-01：领域核心、Contracts 与应用服务骨架

- **任务目标：** 建立模块化单体的领域模型、Ports、Contracts 和统一应用服务调用方式。
- **具体实现范围：** TenantContext、领域错误、服务接口、输入输出契约、依赖边界；定义 ToolExecutionService 接口但不提前实现所有工具逻辑。
- **涉及文件或模块：** `packages/core`、`packages/contracts`、`apps/web/src/modules`（按 Workspace 实际结构调整）。
- **前置依赖：** INF-02、INF-03。
- **实现要求：** Domain Core 不依赖框架/数据库/队列 SDK；所有外部输入运行时校验；统一错误语义。
- **验收标准：** 模块边界清晰；Web、MCP Server、Worker 可共享契约；依赖检查无非法反向依赖。
- **测试要求：** 领域规则单测、契约 Schema 测试、模块依赖检查。
- **前置依赖任务：** INF-02、INF-03。
- **当前状态：** [x] 已完成并通过验收（PR #19，Squash Merge：`93935368188253eaa188716d127976aab3d2efc2`；CI Run #48539142946 全部通过）。已交付框架无关 Domain Core、不可变 TenantContext 与过期校验、ToolExecutionService Port、Zod DTO 契约、保留字段拒绝和依赖边界测试。

#### BE-02：OIDC 身份接入与平台用户映射

- **任务目标：** 接入经评估的成熟身份平台，完成登录会话和平台身份映射。
- **具体实现范围：** OIDC 回调、Issuer/签名/Audience/Nonce/有效期校验、issuer + subject 映射、会话创建/退出。
- **涉及文件或模块：** `apps/web/src/modules/identity`、身份 Provider Adapter、Auth Route Handlers。
- **前置依赖：** BE-01、DB-02；身份平台能力验证和选型确认。
- **实现要求：** 不自行实现完整 OIDC Provider；Mock OIDC 用于本地和 CI；email 仅作展示快照，不作为身份关联键。
- **验收标准：** 登录、回调、登出、会话过期和身份冲突行为符合 OIDC 契约；未登录无法访问受保护资源。
- **测试要求：** Mock OIDC 集成测试、错误 Issuer/签名/Audience/Nonce、过期会话、身份映射冲突。
- **前置依赖任务：** BE-01、DB-02。
- **当前状态：** [进行中] 已实现通用 OIDC Authorization Code + PKCE 登录入口、Discovery/JWKS RS256 ID Token 验证、state/nonce/issuer/audience/azp/exp/iat/nbf 校验、issuer+subject 用户映射、随机不透明 Session（数据库仅存 SHA-256 哈希）、服务端会话查询/撤销和 Next.js 登录/回调/登出/Session API。新增 user_sessions 迁移。Required CI Gate Run #334 全绿，覆盖 Web/MCP/Worker 构建、类型检查、Lint、回归测试、空 PostgreSQL 迁移/集成测试及 MCP Server Docker 镜像构建。通用实现与自动化验收已完成；仍需在已批准的 OIDC Provider 测试租户配置 Web Confidential Client，完成真实登录/回调/登出 E2E 和生产安全评审后，才能将 BE-02 标记完成。Auth0 不因 MCP OAuth PoC 自动成为 Web OIDC 生产选型。

#### BE-03：租户、成员、角色与 TenantContext

- **任务目标：** 实现租户创建/切换、成员关系、邀请和平台角色授权。
- **具体实现范围：** Tenant Owner/Admin/Member 权限、成员邀请/接受/撤销、租户切换、TenantContextFactory。
- **涉及文件或模块：** `apps/web/src/modules/tenant`、`apps/web/src/modules/identity`、相关 API。
- **前置依赖：** BE-02、DB-03。
- **实现要求：** TenantContext 只从服务端验证身份和成员关系构造；请求体、模型参数不能指定 tenantId/userId；平台角色与业务系统角色隔离。
- **验收标准：** 用户可属于多个租户；切换租户必须重新校验成员状态；Owner 最后一个成员保护有效。
- **测试要求：** 角色矩阵、跨租户访问、成员撤销后会话、邀请过期/重复使用、并发 Owner 变更。
- **前置依赖任务：** BE-02、DB-03。
- **当前状态：** [x] 已完成并通过验收（PR #32 已合并；Squash Merge：`61bf341152c666859510b8fe1619446983684398`；Required CI Gate Run #369 全部通过）。
- **当前交付：** TenantRepository、TenantContextFactory、TenantService；租户创建/列表/切换；成员列表、角色变更、Owner 原子转让、成员移除；邀请创建/撤销/接受；迁移 0006 最小权限 RLS 策略；API、数据库和技术设计文档；服务层授权测试。
- **验收结果：** 用户级 RLS 租户列表、首次租户创建、跨租户隔离、邀请邮箱匹配/过期/一次性消费、成员撤销、两个独立连接并发 Owner 转让、最后 Owner 保护均通过 PostgreSQL 17 集成测试；Lint、全 Workspace 类型检查、全部回归测试、Web/MCP Server/Worker 构建、依赖审计和 Docker 构建均通过。

#### BE-04：业务连接管理

- **任务目标：** 管理租户多业务连接、环境、Base URL、认证类型和连接状态。
- **具体实现范围：** Connection CRUD、连接测试、启停、配置版本和访问控制。
- **涉及文件或模块：** `apps/web/src/modules/connections`、Repository、Connector Port。
- **前置依赖：** BE-03、DB-04、SEC-01。
- **实现要求：** Base URL 只能来自可信连接配置；保存和执行时均校验 URL；连接归属必须与 TenantContext 匹配。
- **验收标准：** 一个租户可维护多个系统/环境；非法 URL、越权修改和禁用连接均被阻止。
- **测试要求：** CRUD、角色权限、租户隔离、URL 校验、连接超时和上游失败。
- **前置依赖任务：** BE-03、DB-04、SEC-01。
- **当前状态：** [x] 已完成并通过验收（PR #34 已合并；Squash Merge：`d18affabd3deae57d0d113823ce1d7e6b28c653b`；Required CI Gate Run #389 全部通过）。已交付租户级连接 CRUD、启停、HEAD 连通性测试、Owner/Admin 权限、服务端成员校验、配置版本并发保护及 Connector 安全出口；连接测试仅验证网络可达性，凭证认证验证由 BE-05 负责。

#### BE-05：凭证加密、绑定、验证与回退策略

- **任务目标：** 建立业务 Token 和模型 Provider Key 的统一安全管理能力。
- **具体实现范围：** 信封加密、OpenBao Transit Adapter、个人/租户共享凭证绑定、验证、替换、撤销、密钥版本管理、轮换和 user_first 解析；保留未来 AWS KMS Adapter 的 KeyEncryptionPort 扩展边界。
- **涉及文件或模块：** apps/web/src/modules/credentials、apps/web/src/modules/providers、OpenBao Transit Adapter、DB Repository。
- **前置依赖：** BE-03、DB-04、INF-03；KMS 方案已确认采用自托管 OpenBao Transit，生产部署仍需提供独立 OpenBao 服务、TLS、最小权限 Token 和备份/恢复配置。
- **实现要求：** 个人凭证有效则优先；只有个人凭证不存在且策略允许时才回退共享；个人凭证失效/过期/撤销/验证失败不回退；密文/明文不得由普通 API 读取。生产只允许 OpenBao Transit，禁止本地密钥或环境变量主密钥回退；OpenBao 密钥必须为非导出 AES-256-GCM，保留旧版本解密能力。
- **验收标准：** 凭证创建/替换/验证/撤销状态正确；加密上下文绑定租户和凭证身份；密钥轮换有版本和恢复策略；OpenBao 不可用、封存、权限不足或配置错误时 fail-closed。
- **测试要求：** 加解密、AAD 绑定、篡改检测、配置校验、密钥元数据策略、版本解析、Transit 轮换/服务端 Rewrap、旧版本解密、KMS 不可用、权限矩阵、回退矩阵、日志/响应不泄密、凭证替换并发。
- **前置依赖任务：** BE-03、DB-04。
- **当前状态：** [x] 已完成并通过代码验收（PR #35、#38 均已合并；Squash Merge：`8fc89a8a345b861a5ff0bbb86f87f88f08e4b43e`、`4381196801d6c95801d11328f73414b0f94c4944`；Required CI Gate Run #402、#475 全部通过）。已交付业务/Provider 凭证信封加密、个人优先回退策略、OpenBao Transit Adapter、生产配置与密钥策略校验、DEK provider-side rewrap 和轮换测试。**生产启用仍有独立运维门禁**：部署 OpenBao、TLS、最小权限应用/运维 Token、备份恢复与真实轮换/恢复演练完成前，不得启用生产凭证写入。
#### SEC-01：Connector 网络安全与 SSRF 防护

- **任务目标：** 建立所有外部 HTTP 请求统一经过的安全边界。
- **具体实现范围：** URL/协议/端口校验、DNS 解析与 IP 检查、DNS rebinding、IPv4/IPv6、重定向复检、Header 白名单、超时、响应大小和并发限制。
- **涉及文件或模块：** 建议 `adapters/rest`、`packages/core/ports/connector`、网络安全测试。
- **前置依赖：** BE-01、INF-03。
- **实现要求：** 拦截 localhost、私有/保留 IP、link-local、云元数据地址和非授权端口；模型不得覆盖 Host、Authorization、Cookie 或 Base URL；不允许写操作默认自动重试。
- **验收标准：** 所有 REST/OpenAPI/Adapter 外部请求都走 Connector；安全校验失败时请求不出网。
- **测试要求：** 私网/元数据/DNS rebinding/重定向/IPv6/编码歧义/大响应/超时/并发和 Header 注入测试。
- **前置依赖任务：** BE-01。
- **当前状态：** [x] 已完成并通过验收。Connector Port 与 HTTPS 安全出口已接入连接测试、凭证验证、REST Tool 执行和 OpenAPI 文档拉取；模型 Provider 因流式响应不走 Connector，但新增统一 `assertPublicModelEndpoint` 守卫（HTTPS、拒绝凭证、DNS 全量解析、私网/保留/映射地址拒绝）并禁用重定向。Required CI Gate 与 239 项回归测试（含新增端点策略测试）通过。
- **当前交付：** Connector Port、SecureHttpConnector、IPv4/IPv6 地址策略、DNS 全量校验与 socket pinning、重定向二次校验、Header 白名单、请求/响应大小与超时、租户 Token Bucket、并发 Semaphore、模型端点守卫、SEC-01 威胁模型文档及自动化测试。
- **当前边界：** 限流/并发为进程内保护，多实例共享限流待 TASK-02/Redis；模型端点守卫无法完全消除 DNS rebinding TOCTOU，生产必须叠加出站网络策略（只允许公网出口）。

#### BE-06：Tool Registry、版本、发布与权限过滤

- **任务目标：** 管理平台公共工具和租户工具的定义、版本、发布、禁用和发现。
- **具体实现范围：** Draft、Schema 快照、版本历史、发布/回滚、namespace 冲突检测、工具可见范围。
- **涉及文件或模块：** `apps/web/src/modules/tools/registry`、DB Tool Schema、Contracts。
- **前置依赖：** BE-03、DB-04、BE-01。
- **实现要求：** 平台公共工具只能由 Platform Admin 管理；租户不能覆盖平台 namespace；已发布 Schema 不可被 Draft 修改覆盖；可发现不代表执行授权。
- **验收标准：** 工具生命周期状态合法；按授权上下文返回可发现工具；跨租户工具不可见。
- **测试要求：** 发布状态机、版本不可变、namespace 冲突、平台/租户作用域和授权过滤。
- **前置依赖任务：** BE-03、DB-04。
- **当前状态：** [x] 已完成并通过验收（PR #36 已于 2026-12-11 合并至 `main`；Merge Commit：`ac456fcd7589b791f3bfe9b24fb5ce6d8306d917`；Required CI Gate Run #430 全部通过，包含 Lint、类型检查、回归测试、PostgreSQL 迁移与集成测试、Workspace 构建、依赖安全审计及 MCP Server Docker 构建）。已交付平台/租户 Tool Registry、Draft 与不可变版本快照、发布/撤销/回滚、平台管理员可信授权、租户 Owner/Admin 管理、namespace 保留、RLS 隔离及发现权限过滤。平台管理员授权仍须通过受控数据库运维流程授予/撤销；工具发现不代表执行授权，执行时授权由 BE-07 实现。

#### BE-07：统一 ToolExecutionService 与 REST Tool 执行引擎

- **任务目标：** 实现 MCP、Runtime 和 Worker 共用的统一工具执行入口及可配置 REST 执行能力。
- **具体实现范围：** 授权复核、Tool Schema 校验、连接解析、凭证解析、确认策略、Connector 调用、结果脱敏和审计。
- **涉及文件或模块：** `apps/web/src/modules/tools/execution`、`adapters/rest`、`packages/core`。
- **前置依赖：** BE-05、BE-06、SEC-01、DB-04。
- **实现要求：** 不接受模型提供 tenantId/userId/credentialId/Base URL/Authorization；业务 Token 仅在可信 Connector 上下文注入；上游 401/403/业务错误保留稳定语义；高风险操作要求明确确认。
- **验收标准：** 一个工具可按已发布定义执行；MCP 与 Runtime 复用同一应用服务；工具执行不绕过平台授权、租户隔离和业务系统最终授权。
- **测试要求：** 正常/非法参数/越权/凭证缺失/失效/上游错误/超时/限流/幂等/敏感字段不回显。
- **前置依赖任务：** BE-05、BE-06、SEC-01。
- **当前状态：** [代码验收完成，待真实业务 E2E 与生产联调] PR #39 已合并统一 ToolExecutionService、REST 执行引擎及 Web 运行时组合；PR #40 完成 MCP 网关接线；PR #41/#42 接入 Outbox/Worker 工具处理并收紧 Outbox 读取权限；PR #46 完成一次性高风险操作确认；PR #50 补充授权撤销 fail-closed 协议测试；PR #52 完成 Worker Attempt 租约恢复与迟到结果隔离。代码已进入 `main`，后续仍需真实业务系统端到端调用、真实 MCP 客户端确认交互和生产部署验收；不得将代码验收等同于生产就绪。
- **当前交付：** `apps/web/src/modules/tools/execution` 统一执行入口、受限 Tool 参数 Schema 校验、`namespace.externalName` 解析、连接与凭证解析、确认/幂等策略、Connector 调用、响应映射与敏感字段脱敏、稳定上游错误码、执行审计；Web Runtime 复用同一应用服务；MCP Server 通过签名 Web 内部 API 在线复核授权并转发 `tools/list`/`tools/call`；Worker 通过任务执行内部 API 由 Web 重读可信任务上下文后调用同一服务；高风险确认记录、一次性消费与 MCP Elicitation 接线已合并。相关交付见 PR #39、#40、#41/#42、#46、#50、#52 及 ADR-009。
- **当前边界：** 仍待真实业务系统端到端调用、真实 MCP 客户端 Elicitation 正反向联调，以及目标环境的 HTTPS、Redis ACL/TLS 和专用数据库账号部署验收；不得将 CI/Mock 验证视为真实上游或生产验收。

#### BE-08：模型 Provider 与 BYOK Runtime 适配

- **任务目标：** 保留现有模型能力并接入 SaaS 凭证解析和租户隔离。
- **具体实现范围：** Qwen、DeepSeek、Claude、OpenAI-compatible Provider Adapter；Provider 配置、模型能力声明、流式、取消、超时、错误映射。
- **涉及文件或模块：** 现有 `src/providers/*`、`src/runtime/provider-factory.ts`、`src/runtime/agent.ts`；目标 `apps/web/src/modules/providers`、`runtime`。
- **前置依赖：** BE-05、DB-04、BE-01。
- **实现要求：** Runtime 通过 ProviderCredentialResolver 获取短时执行能力；个人 Key 失效时不回退共享 Key；Provider 能力差异显式声明；MCP Server 不接触模型 Key。
- **验收标准：** 原有 Provider 功能回归通过；SaaS 配置下按用户和租户正确解析 Key；密钥不进入模型可见上下文和日志。
- **测试要求：** Provider Adapter 合约测试、流式/取消/超时、个人/共享 Key 选择矩阵、错误脱敏。
- **前置依赖任务：** BE-05、DB-04。
- **当前状态：** [代码验收完成，待真实厂商 E2E] PR #54 已将 BYOK Key 生命周期收敛到凭证 Buffer：共享 Provider 适配器仅保留 Buffer 引用，在 HTTP 请求边界临时生成 Header 字符串；`ProviderCredentialService` 回调结束（包括异常）后清零 Buffer，回调外保留的 Provider 实例无法继续认证。Required CI Gate Run #48975698895 全部通过（Lint、全 Workspace 类型检查、数据库迁移、233 项回归测试、Web/MCP Server/Worker 构建、Docker 构建和依赖审计）；真实厂商 E2E 与生产联调仍待完成。
- **当前交付：** `adapters/model-providers` 共享适配器（旧 `src/providers/*` 保留为 re-export）；`apps/web/src/modules/providers`（配置校验、能力声明、ProviderRuntimeService、ProviderConfigService、最小请求 Key 验证）；`ProviderCredentialService.withResolvedProviderCredentialForContext`；BYOK 凭证 Buffer 生命周期与回调外 Provider 失效保护；OpenAI-compatible/Claude 回归测试；ADR-010；PR #54（squash merge）。
- **当前边界：** Provider 管理 HTTP 路由属于 API-02；Token 用量统计、平台级 Provider 配置和真实厂商端到端联调尚未完成。

#### BE-09：OpenAPI 3.x 导入、解析与 Draft 生成

- **任务目标：** 将受控 OpenAPI 文档导入并转换为待审核 Tool Draft。
- **具体实现范围：** URL/文件导入、异步解析、Schema 解析、候选 API 选择、认证映射、参数映射、Draft 生成。
- **涉及文件或模块：** `apps/web/src/modules/openapi`、`workers/src/processors/openapi-import`、`adapters/openapi`。
- **前置依赖：** BE-07、TASK-01、DB-04。
- **实现要求：** URL 拉取经过 SSRF；远程 $ref 默认禁用或由受控解析器处理；导入只生成 Draft，绝不自动发布；解析错误可定位和重试。
- **验收标准：** 支持规范范围内 OpenAPI 3.x 文档解析；候选 API 可筛选；Draft Schema 可预览、编辑和测试。
- **测试要求：** 合法/不合法文档、循环引用、远程 $ref、超大文档、恶意 URL、部分解析失败和重复导入。
- **前置依赖任务：** BE-07、TASK-01、DB-04。
- **当前状态：** [代码验收完成，待真实业务 E2E] PR #47 已将 OpenAPI 3.x 解析、受限 Draft 生成、租户隔离导入记录、事务内 Outbox、BullMQ Worker Processor、签名 Web 内部处理、状态查询和有限重试合并；Required CI Gate Run #48965153611 通过。PostgreSQL 集成测试覆盖创建/Outbox/Worker 处理/结果读取/源文档脱敏/不自动发布。原始文档仅供处理，结果只保存为可审核 Draft；真实业务系统导入与部署环境 E2E 仍待验证。
- **当前交付：** `adapters/openapi`（JSON/YAML 解析、本地引用/循环检测、远程 $ref 拒绝、Schema 收敛、Draft 生成与命名去重）；`apps/web/src/modules/openapi`（成员/连接复核、Connector URL 拉取、Draft 注册表校验）；单元测试和 ADR-011。
- **异步交付：** `openapi_imports` RLS 表与迁移；`OpenApiImportJobService`；`POST/GET /api/v1/openapi/imports`；Outbox → BullMQ → Worker → 签名 Web 内部处理；状态、结果和失败信息持久化。
- **当前边界：** `workers/src/processors/openapi-import`、`openapi_imports` 状态持久化和原始文档暂存于租户隔离的 PostgreSQL 导入记录，后续可迁移到 ObjectStorage；OpenAPI `securitySchemes` 不自动映射，认证由调用方选择已配置 Connection；写操作的 Query/Header 参数和组合 Schema 暂不支持。

#### BE-10：Skills 管理与现有 Skills Runtime 兼容

- **任务目标：** 将现有 Skills 能力纳入租户/平台范围管理，同时保持当前 Skill Runtime 行为。
- **具体实现范围：** Skill 元数据、版本、发布/禁用、权限过滤、运行时读取与版本绑定。
- **涉及文件或模块：** 现有 `src/skills/runtime.ts`、`skills/*`；目标 `apps/web/src/modules/skills`。
- **前置依赖：** BE-03、DB-04、BE-06。
- **实现要求：** Skill 不承载业务凭证；不得把 Token/Key 写入 Skill 内容；平台和租户 Skill 作用域清晰。
- **验收标准：** 现有商标 Skill 运行不回退；Skill 管理、版本和权限规则有效。
- **测试要求：** Skill 加载、版本切换、权限过滤、恶意内容和敏感信息扫描。
- **前置依赖任务：** BE-03、DB-04、BE-06。
- **当前状态：** [代码验收完成，待真实 Auth0 客户端 Skills E2E] PR #48 已将 SaaS MCP Server 请求级远程 SkillSource、签名 Web 内部 API、SkillRuntimeCatalog 和平台/租户 Skill 发布运行时合并；PR #51 完成 OpenAPI/Skills 集成审计。运行时仅返回已发布平台/租户 Skills，并复核 tools:read 授权、成员关系、版本摘要和内容长度；独立 `platform_audit_logs`、平台管理员 RLS 及 Skill 版本/发布/禁用事务内审计已实现。Required CI Gate Run #48965153611 通过；真实 Auth0 客户端 Skills E2E 仍待验证。独立本地模式继续使用 filesystem Skills。
- **当前交付：** `skills`/`skill_versions` 表与 RLS；`SkillRepository`；`apps/web/src/modules/skills`（输入校验、凭证扫描、版本摘要、管理服务、SkillRuntimeCatalog）；ADR-012。
- **运行时接线：** `/internal/v1/mcp/skills/list`、`/skills/read`；MCP Server `createSaasSkillExtension`；官方 SDK `SkillsExtension`、`skill://saas/{name}/SKILL.md`；SHA-256/size 校验与私有零 TTL 缓存。
- **当前边界：** 平台 Skill 写入审计现由独立 `platform_audit_logs` 记录，RLS 仅允许 active Platform Admin 读取/追加且不提供 UPDATE/DELETE；审计元数据不保存 Skill 正文。`trademark-import` 依赖本地文件上传/旧工具，保留在独立本地模式，待 EXT-01 商标 Adapter 接入后迁移 SaaS 版本。

### D. 队列、任务与对象存储

#### TASK-01：任务持久化、Outbox 与幂等基础

- **任务目标：** 建立 PostgreSQL 权威任务状态和可靠事件发布机制。
- **具体实现范围：** tasks、task_attempts、idempotency_records、outbox_events；任务状态机、事务内 Outbox 写入和发布确认。
- **涉及文件或模块：** `packages/database/schema/tasks.ts`、`packages/queue`、`apps/web/src/modules/tasks`。
- **前置依赖：** DB-04、INF-03。
- **实现要求：** PostgreSQL 是任务业务状态源；BullMQ 只做调度投递；幂等键绑定租户/操作/请求摘要；状态转换通过事务控制。
- **验收标准：** DB 提交与消息投递之间无静默丢失；重复请求返回同一任务或明确冲突；Outbox 可重放。
- **测试要求：** DB 成功队列失败、重复发布、重复消费、并发状态变更、幂等键冲突和恢复测试。
- **前置依赖任务：** DB-04、INF-03。
- **当前状态：** [代码验收完成，待生产环境验收] PR #39、#41、#42、#44 已将任务/幂等/Outbox 事务写入、Outbox 原子认领与投递确认、受限 Dispatcher 数据权限及 Redis/BullMQ 集成测试合并到 `main`；Worker 消费重复投递安全、稳定 Job ID 和任务状态以 PostgreSQL 为权威。生产数据库专用 Outbox 账号配置、Redis ACL/TLS 服务端验收及真实部署演练仍是上线门禁。
- **当前交付：** `apps/web/src/modules/tasks`（TaskService、OutboxDispatcher、稳定摘要与退避）；`TaskRepository.claimForExecution/complete/fail/requeue/cancel/expire`；`IdempotencyRepository.findAny/fail`；ADR-013。
- **当前边界：** 跨租户 Outbox 分发已由独立 Dispatcher 账号和列级权限路径实现；Dispatcher 只读取路由/投递元数据，不读取业务命令或凭证。生产部署仍须由 DBA 执行 `deploy/postgres/worker-outbox-role.sql` 并注入专用 `OUTBOX_DATABASE_URL`；任务 HTTP API 由 API-03 分批交付。

#### TASK-02：Redis、BullMQ 与 Worker 运行框架

- **任务目标：** 建立可靠队列、消费者、重试、延迟任务和 Worker 生命周期管理。
- **具体实现范围：** Queue Port/Adapter、BullMQ 队列注册、消费者启动/关闭、退避重试、并发配置、死信/失败任务处理和监控。
- **涉及文件或模块：** `packages/queue`、`workers/src/consumers`、`workers/src/processors`、部署配置。
- **前置依赖：** TASK-01、INF-02、INF-03。
- **实现要求：** Worker 从 PostgreSQL 任务记录验证 tenant_id、任务类型和状态并重建可信上下文；不得信任队列消息 tenantId；处理器必须幂等；Worker 只获得任务所需最小基础设施权限。
- **验收标准：** Worker 可安全启动/停止；失败任务按策略重试；任务状态和尝试记录一致；非法/过期/跨租户任务被拒绝。
- **测试要求：** 重试、退避、并发、优雅关闭、重复消费、伪造 tenantId、任务取消和死信处理。
- **前置依赖任务：** TASK-01。
- **当前状态：** [代码验收完成，待生产环境验收] PR #41/#42 完成 Outbox Dispatcher、Worker Tool Processor 及路由元数据最小权限；PR #44 增加 Redis 7/BullMQ 并发消费、稳定 Job ID 去重和优雅关闭集成测试；PR #52 完成 Task Attempt 租约过期恢复、重试上限及旧 Worker 迟到结果隔离；PR #53 强制生产 Redis URL 使用 `rediss://` 与密码认证。Worker Outbox 周期扫描、失败退避/死信、SaaS Tool Processor、OpenAPI Import Consumer、心跳和崩溃恢复均已合并。租约重放安全已修复：Attempt 在调用上游前持久化 `execution_started_at`，租约过期时若该字段非空则任务进入 `failed/TASK_EXECUTION_INTERRUPTED`，绝不自动重放可能已产生外部副作用的执行；仅未触达上游的崩溃 Attempt 才允许恢复。迁移 `0015_task_execution_started` 与崩溃窗口集成测试已通过。生产 Redis ACL/TLS、多实例与目标环境部署演练仍是上线门禁。
- **当前交付：** `packages/queue`（QueuePublisher/Consumer、BullMQ、InMemory Adapter）；`OutboxDispatchRepository` 与 `0010_outbox_dispatch_lease` 迁移；`workers/src/consumers/outbox-dispatcher.ts` 周期分发；`workers/src/internal-api/task-execution-client.ts` 与默认 `tool-execution` Processor；独立 `openapi-import` Consumer；Task Attempt 心跳/租约恢复和旧 Worker 写回保护；`0015_task_execution_started` 迁移及 `markExecutionStarted` 副作用边界；`/internal/v1/tasks/execute` 仅接收 taskId、由 Web 重读 Task/Tool/发布版本并调用 ToolExecutionService；专用 Outbox DB 账号列级权限脚本；租约、重复投递、崩溃恢复、内部服务认证和 Worker Processor 测试。
- **当前边界：** 生产必须先执行 `deploy/postgres/worker-outbox-role.sql` 并注入独立 `OUTBOX_DATABASE_URL`；Worker 常规 `DATABASE_URL` 仍保留 RLS。真实 Redis ACL/TLS、Web 内部 HTTPS 路由和多实例部署待目标环境验收；running 任务协作取消尚未实现。租约恢复已区分“尚未触达上游”（可安全重试）与“上游副作用结果不确定”（终止为 `TASK_EXECUTION_INTERRUPTED`，需人工确认），崩溃窗口集成测试已覆盖。生产仍需验证 Redis stalled-job 重投、多机多实例与长任务心跳。BE-09 OpenAPI Import Processor 已由独立 Consumer 接入。

#### OBJ-01：ObjectStorage Port 与 Provider Adapter

- **任务目标：** 将对象存储从具体 SDK 中抽象出来，支持 OSS/S3/R2 可配置接入。
- **具体实现范围：** 统一上传、下载、删除、元数据、短期签名 URL、分段上传能力；实现 Aliyun OSS、AWS S3、Cloudflare R2 和 Local Test Adapter。
- **涉及文件或模块：** 建议 `packages/core/ports/object-storage.ts`、`packages/storage/providers/*`；现有 `src/file-storage.ts`。
- **前置依赖：** INF-02、INF-03；DB-04 中 files 元数据模型。
- **实现要求：** 业务模块不依赖厂商 SDK；明确 OSS 与 S3 API 差异；存储记录 provider、bucket/逻辑容器、object key、region（适用时）、ETag/校验和和状态；凭证由 Secret Manager/KMS 管理。
- **验收标准：** 三种 Provider 实现统一 Port；配置切换不改变业务代码；Provider 切换不自动迁移历史对象。
- **测试要求：** Adapter 合约测试、上传/下载/删除/签名 URL/元数据/分段能力；Mock 与真实云服务测试分开标识。
- **前置依赖任务：** INF-02、DB-04。
- **当前状态：** [进行中] ObjectStorage Port、Local/S3/R2/OSS Adapter、多段上传、签名 URL、配置工厂与 Adapter 合约测试已完成；真实云服务联调因无凭证未执行。
- **当前交付：** `packages/core/src/ports/object-storage.ts`；`packages/storage`（Local、S3/R2、OSS、factory、配置解析）；ADR-014。
- **当前边界：** 真实 OSS/S3/R2 网络与权限测试需要部署凭证；`stored_files` 元数据读写接入与文件 HTTP API 属于后续任务。

#### OBJ-02：对象迁移、校验与存储生命周期

- **任务目标：** 保障现有文件迁移和未来 Provider 切换的完整性与可回滚性。
- **具体实现范围：** 迁移任务、对象清单、校验和比对、重试、切换标记、生命周期清理和失败补偿。
- **涉及文件或模块：** `workers/src/processors/storage-migration`、files Repository、迁移工具和运维文档。
- **前置依赖：** OBJ-01、TASK-02、DB-05。
- **实现要求：** Provider 切换与历史对象迁移是两个独立动作；不允许未经校验切换读取路径；保留旧对象回滚窗口。
- **验收标准：** 迁移数量、大小和校验和可对账；失败对象可单独重试；切换和回滚步骤可执行。
- **测试要求：** 中断恢复、重复执行、校验不一致、源/目标不可用、部分切换和回滚演练。
- **前置依赖任务：** OBJ-01、TASK-02、DB-05。
- **当前状态：** [进行中] 对象迁移服务、源/目标校验、重复执行幂等、dry-run、逐对象失败隔离、生命周期删除和 Worker 处理器已完成；Provider 切换标记与回滚运维流程尚未接入数据库/部署自动化。
- **当前交付：** `packages/storage/src/migration.ts`；`workers/src/processors/storage-migration.ts`；迁移/清理单元测试；ADR-014。
- **当前边界：** 不自动切换读取 Provider、不删除源对象；迁移清单来自调用方/数据库，批量进度和运维文档待后续任务。

### E. API 接口与 MCP 边界

#### API-01：SaaS API 契约与 OpenAPI 3.x 规范化

- **任务目标：** 将 API-DESIGN 中的接口清单补齐为可生成、可验证的机器契约。
- **具体实现范围：** operationId、认证授权、Path/Query/Header/Body Schema、成功响应、错误码、幂等/事务/审计行为；生成或校验 TypeScript/Zod Contracts。
- **涉及文件或模块：** 建议 `packages/contracts/openapi`、`packages/contracts/schemas`、`docs/API-DESIGN.md`。
- **前置依赖：** BE-01；相关领域模型评审。
- **实现要求：** 不把 API-DESIGN 的接口目录误当作所有端点已经具备完整契约；每个进入开发的接口必须先有完整契约和错误语义。
- **验收标准：** 已排期 API 均有 OpenAPI 请求/响应定义；Schema、TypeScript 类型和接口测试一致。
- **测试要求：** OpenAPI 校验、Schema 合约测试、成功/参数错误/认证/授权/404/幂等测试。
- **前置依赖任务：** BE-01。
- **当前状态：** [x] 已完成并通过验收。OpenAPI 3.x 机器契约扩展至 80 个操作，覆盖身份租户、连接与业务凭证、Provider/BYOK、Tools（含受控测试）、Skills、Tasks、Files、OpenAPI 导入管理、MCP 客户端/授权、审计与用量；spec 校验、operationId/路径参数/幂等 Header/内部服务身份和 Schema 测试全部通过。
- **当前交付：** `packages/contracts/openapi/saas-v1.json`（80 operations）；`scripts/api01/generate-contract.mjs`；`packages/contracts/src/saas-api.ts`（含业务凭证、工具测试、OpenAPI 选择请求契约）；API-01 合约测试；ADR-015。
- **当前边界：** 契约使用统一 `{code,message,data}` 成功信封与 `{code,message,requestId}` 错误信封；未排期的新端点仍必须先补契约再开发。

#### API-02：Next.js SaaS API 基础与内部服务契约

- **任务目标：** 建立统一外部 Route Handler 规范和 MCP Server 私有内部 API。
- **具体实现范围：** /api/v1 响应/错误封装、认证上下文、requestId、mTLS 或短期签名服务身份、内部 MCP list/call/introspect/cancel 契约。
- **涉及文件或模块：** `apps/web/src/app/api/v1`、`apps/web/src/app/internal/v1`（内部路径以设计评审为准）、`apps/mcp-server`、`packages/contracts`。
- **前置依赖：** API-01、BE-02、BE-03、BE-01。
- **实现要求：** 内部 API 不向浏览器或普通租户 Token 开放；Web 重新验证服务身份、授权、成员和撤销状态；Route Handler 不承载复杂业务逻辑。
- **验收标准：** 外部与内部 API 的认证/授权边界可验证；MCP Server 无数据库直连能力。
- **测试要求：** 内部服务身份伪造/过期/重放、Audience 错误、授权撤销、错误响应契约和租户隔离。
- **前置依赖任务：** API-01、BE-02、BE-03。
- **当前状态：** [代码验收完成，待生产联调] 统一成功/错误信封、requestId、内部服务 HMAC 短时令牌（method/path/body 绑定 + jti 防重放）、内部 MCP list/call/introspect 路由、MCP Server 签名客户端和统一授权包装已实现；Redis `SET NX EX` 跨实例重放缓存与 Redis 故障 fail-closed 测试通过。生产 Web 与 Worker 均在启动时强制要求 `rediss://` 和密码认证；目标 Redis 服务端 ACL、TLS 证书、网络白名单、mTLS、密钥轮换和真实 Web/MCP HTTPS 部署联调仍待完成。
- **当前交付：** `apps/web/src/server/api-response.ts`、`api-handler.ts`、`internal-api.ts`；`packages/contracts/src/internal-service-auth.ts`；`apps/web/src/app/internal/v1/mcp/*`；ADR-016。
- **当前边界：** 生产必须配置带 TLS 和密码认证的共享 `REDIS_URL`；Redis 不可用时内部认证 fail-closed。Redis 服务端 ACL 最小权限、TLS 证书和网络白名单、mTLS 仍待部署验收；cancel 明确返回 `REQUEST_NOT_CANCELLABLE`；现有 `/api/v1` 旧路由响应尚未全部迁移到新信封。

#### API-03：业务模块 REST API 交付

- **任务目标：** 按领域模块交付身份租户、连接凭证、Provider、Tools、OpenAPI、Tasks、Files、Skills、审计和用量 API。
- **具体实现范围：** 分批实现 API-DESIGN 已列出的接口；每批独立契约、授权、业务服务和测试，不将所有 API 塞入一个大任务。
- **涉及文件或模块：** `apps/web/src/app/api/v1/*`、各 `modules/*`、`packages/contracts`。
- **前置依赖：** API-02；对应业务模块任务完成。
- **实现要求：** 所有 API 按可信 TenantContext 授权；资源 ID 不代表权限；敏感字段不回显；写操作按要求幂等并审计。
- **验收标准：** 每组 API 具备契约、实现、授权矩阵、错误码和测试；无仅有路由但业务逻辑缺失的空接口。
- **测试要求：** 按模块执行接口集成测试、契约测试、权限矩阵、租户隔离和敏感数据脱敏。
- **前置依赖任务：** API-01、API-02、对应 BE/DB 任务。
- **当前状态：** [x] 已完成并通过验收。身份与租户、连接与业务凭证（创建/脱敏列表/验证/替换/撤销/删除）、Provider/BYOK（配置、凭证、验证、测试）、Tools（注册表、受控测试）、Skills、Tasks、Files（multipart 上传、元数据、短期下载 URL、删除）、OpenAPI 导入（创建/查询/候选/选择/Draft/取消）、MCP 客户端与授权、审计与用量 API 均已实现统一信封、服务端授权和租户隔离。PostgreSQL 集成测试覆盖凭证可见性/验证/替换/删除、文件上传/下载/删除、OpenAPI 候选选择与幂等 Draft 生成；全量 239 项测试通过。
- **当前交付：** `apps/web/src/app/api/v1/{connections,credentials,providers,provider-credentials,tools,skills,tasks,files,openapi,mcp-clients,oauth-authorizations,audit-logs,usage,tenants,me,tenant-context}`；`modules/{credentials,files,audit,usage,openapi}` 应用服务；`0015_task_execution_started`、`0016_openapi_import_cancel` 迁移。
- **当前边界：** 未执行真实浏览器/HTTP E2E 与生产存储凭证联调；大文件分段上传、用量记录写入（BE-08 Token 统计）和供应商侧 Auth0 Grant 撤销仍属后续能力。

#### MCP-01：MCP OAuth 资源访问与协议网关

- **任务目标：** 将独立 MCP Server 改造为只负责协议和授权资源入口的网关。
- **具体实现范围：** OAuth Protected Resource Token 验证、元数据发现、Tool List/Call 转发、内部服务身份、撤销状态复核。
- **涉及文件或模块：** 现有 `src/mcp-server.ts`、`src/index.ts`；目标 `apps/mcp-server/src/{protocol,auth,internal-api}`。
- **前置依赖：** API-02、AUTH-01、BE-06、BE-07。
- **实现要求：** OAuth 2.1 + PKCE；Audience/Scope/过期/撤销校验；MCP Server 不访问 DB/Redis/KMS/ObjectStorage/业务 Token/模型 Key；不得把 ID Token 当 MCP Access Token。
- **验收标准：** 标准 MCP Client 可完成授权、工具发现和调用；网关只能通过私有内部 API 执行业务。
- **测试要求：** MCP 协议 Smoke Test、Token 错误/撤销、Scope/Audience、内部服务认证、工具发现过滤和工具调用转发。
- **前置依赖任务：** API-02、AUTH-01、BE-06、BE-07。
- **当前状态：** [代码验收完成，待真实 Auth0 与客户端验收] PR #40 已于 2026-12-12 合并至 `main`（Merge Commit：`865a6632218c777240e5f2f12ca914c4c4c8f497`）；Required CI Gate Run #48934465295 全部通过。已按确认的 Auth0 Namespaced Claims 约定验证 tenant/user/authorization 身份并传入 MCP SDK 每请求 Server Factory；每个请求创建独立 MCP Server，先通过 Web 内部 API 在线复核授权状态，再加载当前租户工具快照；动态 `tools/list` 与 `tools/call` 转发至 Web Tool Registry / ToolExecutionService。SaaS 模式不注册旧的本地商标 Token 直连导入工具，生产配置对 MCP OAuth 与 Web 内部 API 缺失采取 fail-closed。
- **当前交付：** Auth0 Claims 验证、请求级租户隔离、Web 内部 API 动态工具注册/执行、在线授权 introspection、生产配置校验、MCP 使用指南及协议集成测试；租户授权记录查询/撤销 API；Owner/Admin 与成员自助权限已覆盖，并由在线 introspection 即时执行撤销。
- **当前边界：** 平台数据库中的授权撤销可即时阻断已签发 Access Token；Auth0 Management API Grant / Refresh Token Family 供应商侧撤销（如需彻底终止供应商授权）仍待接入。Auth0 测试租户真实 Token Claims/撤销 E2E，以及 Claude Code、Claude Desktop、ChatGPT 等真实客户端联调仍待完成。MCP-01 的代码与 CI 验收已完成，但不得据此标记为生产就绪。

### 安全边界收尾

#### SEC-01：高风险工具用户确认

- **任务目标：** 在 MCP SaaS 工具执行入口实现明确、可审计、不可重放的用户确认机制。
- **实现范围：** 数据库一次性确认记录；绑定 tenant/user/tool/version/规范化参数 SHA-256 摘要；5 分钟 TTL；执行时原子消费；MCP Elicitation 用户交互；Web 内部确认签发 API。
- **安全要求：** 不保存原始业务参数；拒绝、取消、过期、参数/用户/工具版本不匹配和重复消费均 fail-closed；不支持 Elicitation 的客户端不得执行高风险工具。
- **当前状态：** [代码验收完成，待真实客户端联调] 数据库一次性确认记录、tenant/user/tool/version/规范化参数摘要绑定、5 分钟 TTL、原子消费、审计、MCP Elicitation 和 Web 内部签发 API 已实现；Required CI Gate Run #48934465295 通过，包含确认记录的 PostgreSQL 集成测试。真实 MCP Client Elicitation 正反向联调仍待完成。Worker 异步任务继续 fail-closed，不接受尚未绑定同等确认凭证的高风险操作。

### F. 用户认证与权限

#### AUTH-01：MCP OAuth 2.1 授权服务器能力评估与接入

- **任务目标：** 验证同一成熟身份平台是否同时满足 OIDC 与当前 MCP Authorization Server 要求，并完成授权接入。
- **协议基线：** 按 MCP 2026-07-28 Authorization 规范评估；客户端注册以预注册 / CIMD 为优先，DCR 仅用于旧客户端兼容；不得继续把 DCR 作为默认首选。
- **具体实现范围：** OIDC Discovery、OAuth AS Metadata（RFC 8414）、Protected Resource Metadata（RFC 9728）、Authorization Code + PKCE S256、State / Nonce、Redirect URI、Resource Indicators（RFC 8707）与 Audience 绑定、Scope、CIMD、预注册、DCR 兼容、Token Introspection / Revocation、Refresh Token Rotation。
- **涉及文件或模块：** 身份 Provider Adapter、`apps/web/src/modules/identity`、MCP Auth Adapter、部署配置、`docs/AUTH-01-PROVIDER-EVALUATION.md`。
- **前置依赖：** BE-01；外部身份平台产品、托管/自托管方式和测试账户需先确认。
- **实现要求：** 优先一个成熟身份平台承担 OIDC + OAuth AS；必须验证 `resource` 同时进入授权和 Token 请求，Access Token Audience 精确绑定 MCP Server；MCP Server 必须验证 Issuer、签名、Audience、Scope、有效期和撤销状态；ID Token 不得作为 API Access Token。供应商标记为 Experimental / Early Access 的能力必须单独记录，不能视为生产 GA。
- **验收标准：** 能力矩阵、供应商 PoC 和端到端授权结果经确认；至少验证 CIMD 或经批准的预注册方案；错误 Audience、错误 Issuer、过期 Token、撤销授权和 Scope 不足均被拒绝；明确生产可用性与供应商能力限制。
- **测试要求：** PKCE S256、State / Nonce、Redirect URI、CIMD 元数据校验与缓存、Resource Indicator / Audience、Scope、JWKS 轮换、过期、Introspection / Revocation、Refresh Token Rotation、MCP 客户端兼容和错误 Issuer 测试。
- **前置依赖任务：** BE-01。
- **当前状态：** [代码实现完成，待真实 Auth0 与客户端验收] Auth0 OIDC Discovery/JWKS RS256 Access Token 验证、RFC 9728 Protected Resource Metadata、Audience/Scope/PKCE、MCP Bearer 认证均已实现。MCP 网关通过 Web 内部 API 在线查询本地 `oauth_authorizations` 当前状态；撤销数据库授权后，后续 MCP 请求立即被拒绝，且已加入协议层负向测试。仍待 Auth0 测试租户真实 Token Claims/撤销 E2E、Auth0 Management API Grant/Refresh Token Family 供应商侧撤销（如需彻底终止供应商授权）、Claude Code/Claude Desktop/ChatGPT 真实客户端联调及 CIMD GA 能力确认。不得将其标记为生产就绪。PoC 记录见 `docs/AUTH-01-CLIENT-POC.md`。

#### AUTH-02：平台角色、API Scope 与授权策略

- **任务目标：** 将平台角色、租户角色、OAuth Scope 和资源归属统一纳入服务端授权。
- **具体实现范围：** Platform Admin、Tenant Owner/Admin/Member、管理接口权限、工具发布范围、MCP Client 授权和敏感操作确认策略。
- **涉及文件或模块：** `apps/web/src/modules/authorization`、TenantContext、Tool Registry、API middleware。
- **前置依赖：** BE-03、AUTH-01。
- **实现要求：** 前端隐藏按钮不等于授权；Platform Admin 不自动获得租户业务凭证；目标业务系统仍是最终业务授权者。
- **验收标准：** 权限矩阵落地到服务端；未授权访问被拒绝；工具发现与执行授权分离。
- **测试要求：** 角色 × API × 资源 × Scope 矩阵测试、越权访问、授权撤销和高风险操作确认。
- **前置依赖任务：** BE-03、AUTH-01。
- **当前状态：** [x] 已完成并通过验收。平台/租户角色 × 动作矩阵、MCP Scope、工具发现/执行分离策略已实现；连接、业务凭证、Provider/BYOK、Skills、Tools、审计、用量和 MCP 授权管理均通过统一策略判定角色权限，资源归属（本人凭证/文件/授权）仍由各服务追加校验。内部 MCP 路由执行 Scope 与数据库授权复核，高风险确认由 ConfirmationVerifier 执行。
- **当前交付：** `apps/web/src/modules/authorization/policy.ts` 及测试；各业务服务统一调用 `tenantActionAllowed`。
- **当前边界：** 前端路由守卫与按钮隐藏仅用于交互控制；Auth0 Grant/Refresh Token Family 供应商侧撤销仍由 MCP-01 后续接入，不影响本地服务端授权判定。

### G. 前端管理端

#### FE-01：Next.js 管理端基础工程与设计系统

- **任务目标：** 建立管理端 App Router、认证布局、导航框架和通用 UI 规范。
- **具体实现范围：** Next.js 应用、登录/仪表盘布局、菜单、主题、错误/加载/空状态、表单与表格基础组件。
- **涉及文件或模块：** `apps/web/src/app`、`apps/web/src/components`、样式与 UI 配置。
- **前置依赖：** INF-02、INF-03、BE-02。
- **实现要求：** 使用 React + TypeScript + Ant Design；页面不直接访问数据库；服务端/客户端边界清晰；可访问性和响应式设计。
- **验收标准：** 管理端可构建、登录后进入受保护布局；通用组件状态完整；导航按授权过滤。
- **测试要求：** 页面渲染、导航权限、错误/加载/空状态、基础无障碍和构建测试。
- **前置依赖任务：** INF-02、BE-02。
- **当前状态：** [进行中] 已引入 Ant Design 6，建立主题 Provider、受保护管理端布局、登录页、Dashboard、响应式侧边导航、跳过链接和加载/空/错误状态组件；导航按租户角色过滤并有单元测试。FE-02/03 页面已交付，FE-04/05 已交付主要页面。
- **当前交付：** `apps/web/src/components/layout/*`、`components/ui/page-states.tsx`、`app/(dashboard)/layout.tsx`、`dashboard`、`tenants`、`connections`、`providers`、`tools`、`skills`、`tasks`、`audit`、`usage`、`login`、`globals.css`、`lib/api-client.ts`；`modules/authorization/navigation.ts`。
- **当前边界：** 页面级渲染测试与真实浏览器无障碍审计未执行；FE-04 的工具 Draft 编辑器/发布回滚操作、FE-05 的 MCP Client 授权撤销页面仍待补齐。

#### FE-02：Dashboard、租户与成员管理页面

- **任务目标：** 提供平台首页、租户创建/切换、成员/邀请和角色管理界面。
- **具体实现范围：** Dashboard 汇总、租户列表/创建/设置、成员列表、邀请、角色修改和移除。
- **涉及文件或模块：** `apps/web/src/app/(dashboard)`、`modules/tenant`、租户 UI 组件。
- **前置依赖：** FE-01、BE-03、API-03。
- **实现要求：** 所有页面数据来自 SaaS API；前端权限仅作体验控制，服务端重新授权；明确空状态和错误恢复。
- **验收标准：** 用户可完成租户创建/切换和成员管理；越权操作服务端拒绝。
- **测试要求：** 页面集成测试、角色可见性、表单校验、租户切换和失败状态。
- **前置依赖任务：** FE-01、BE-03、API-03。
- **当前状态：** [待验证] 已实现 `/tenants` 租户列表/创建/切换，以及成员列表、角色变更、移除、邀请创建/列表/撤销界面；所有数据经 `/api/v1` 获取，错误与空状态可见。页面构建通过；浏览器集成测试与角色可见性 E2E 尚未执行。

#### FE-03：连接与业务凭证管理页面

- **任务目标：** 提供多业务连接、环境、连接测试和凭证安全管理界面。
- **具体实现范围：** 连接列表/编辑/测试/禁用；个人和共享凭证添加、验证、替换、撤销及状态展示。
- **涉及文件或模块：** `apps/web/src/app/(dashboard)/connections`、`modules/connections`、`modules/credentials`。
- **前置依赖：** FE-01、BE-04、BE-05、API-03。
- **实现要求：** 凭证明文只在受控提交表单短暂存在，不回显；共享凭证操作按 Owner/Admin 权限；明确个人凭证无效不回退共享凭证。
- **验收标准：** 连接生命周期和凭证操作完整；凭证页面只展示脱敏状态。
- **测试要求：** 表单校验、角色权限、敏感字段不回显、失败/过期/撤销状态。
- **前置依赖任务：** FE-01、BE-04、BE-05、API-03。
- **当前状态：** [待验证] 已实现 `/connections` 连接列表/创建/编辑/测试/启停，以及凭证脱敏列表、添加、验证、撤销、删除界面；Base URL 与凭证明文不在页面回显。页面构建通过；浏览器集成测试与敏感字段不回显 E2E 尚未执行。

#### FE-04：REST Tool 与 OpenAPI 管理页面

- **任务目标：** 提供 Tool 草稿编辑、Schema 配置、测试、发布、版本回滚和 OpenAPI 导入 UI。
- **具体实现范围：** REST Tool 编辑器、参数 Schema、Header/Path/Query 映射、导入任务进度、候选 API 选择、Draft 预览和发布。
- **涉及文件或模块：** `apps/web/src/app/(dashboard)/tools`、`apps/web/src/app/(dashboard)/openapi`、`modules/tools`、`modules/openapi`。
- **前置依赖：** FE-01、BE-06、BE-07、BE-09、API-03。
- **实现要求：** Base URL/受保护 Header 不允许模型覆盖；OpenAPI 导入生成 Draft，不自动发布；发布前展示风险和权限范围。
- **验收标准：** 管理员可配置、测试、发布、禁用和回滚工具；导入过程状态可见。
- **测试要求：** 编辑器校验、发布权限、版本不可变、导入失败恢复、Draft 不自动发布。
- **前置依赖任务：** FE-01、BE-06、BE-07、BE-09、API-03。
- **当前状态：** [进行中] 已实现 `/tools` 已发布工具发现、受控测试和 OpenAPI 导入（创建/轮询/生成 Draft/取消）界面。Draft 全量编辑器、工具发布/禁用/回滚页面操作及导入候选筛选 UI 尚未实现。

#### FE-05：Provider、MCP Client、Skills、审计与用量页面

- **任务目标：** 提供剩余管理功能的页面入口和状态展示。
- **具体实现范围：** Provider 配置/Key 状态、MCP Client 与授权撤销、Skills 管理、审计日志查询、用量统计。
- **涉及文件或模块：** `apps/web/src/app/(dashboard)/providers`、`mcp-clients`、`skills`、`audit`、`usage`。
- **前置依赖：** FE-01；对应 BE/API 模块完成。
- **实现要求：** 本阶段只做用量记录和配额能力；不实现未确认的支付、自动扣费或商业套餐流程。
- **验收标准：** 页面数据与 API 契约一致；凭证不回显；审计筛选和用量维度准确。
- **测试要求：** Provider 凭证状态、授权撤销、Skills 权限、审计筛选、统计汇总和空/错误状态。
- **前置依赖任务：** FE-01、BE-08、BE-10、MCP-01、API-03。
- **当前状态：** [待验证] 已实现 `/providers`（Provider 配置/创建/测试/BYOK Key 状态与验证/撤销）、`/skills`（列表/创建/发布/禁用）、`/mcp-clients`（客户端列表、OAuth 授权撤销）、`/audit`（筛选查询）、`/usage`（汇总与分类）页面。页面构建通过；浏览器集成交互与真实授权撤销 E2E 尚未执行。

### H. 文件、商标 Adapter 与外部集成

#### EXT-01：商标业务 Adapter 迁移

- **任务目标：** 保留现有商标仓库业务能力，并将其接入统一 Adapter/Tool 执行边界。
- **具体实现范围：** 盘点 `warehouse-client`、现有 Tool/Skill 交互；定义商标 Adapter；接入 Connector、Tool Registry、审计和统一错误处理。
- **涉及文件或模块：** 现有 `src/warehouse-client.ts`、`skills/trademark-import`；目标 `adapters/trademark`。
- **前置依赖：** BE-07、BE-10、OBJ-01；具体业务接口和数据契约需要现状核查。
- **实现要求：** 不复制目标商标系统的角色/数据权限；业务系统负责最终授权；保留原有数据和调用行为。
- **验收标准：** 现有商标核心流程在新执行链路可用；错误、权限、审计和数据兼容符合要求。
- **测试要求：** Adapter 合约测试、现有业务回归、上游错误、超时、凭证失效和数据一致性测试。
- **前置依赖任务：** BE-07、BE-10、OBJ-01。
- **当前状态：** [代码验收完成，待真实业务 E2E 与生产联调] PR #63 已 squash merge 至 `main`（合并提交 `5657731425592eac1ab8621bf7e7ed3aa5705f83`）。CI Run #737 全部通过：Lint、全 Workspace 类型检查、回归测试、PostgreSQL 空库迁移、Web/MCP Server/Worker 构建、Docker 镜像构建及依赖安全审计。真实商标仓库凭证、租户身份映射和上游 Idempotency-Key 行为仍待联调。

- **当前交付：** `adapters/trademark` 实现 Multipart 商标导入 Adapter，并接入 SaaS ToolExecutionService、Tool Registry、Credential Resolver、统一错误处理和审计；SaaS 工具仅接收 `fileId/importType`，Web FileService 在服务端校验租户成员、文件所有权、Provider、大小和 SHA-256 后经 ObjectStorage Port 读取。高风险操作使用一次性确认；Connection 使用专用 Connector、请求/Trace 传播和受限并发/速率；Adapter 发送确定性 `Idempotency-Key`，但不向 MCP 客户端宣称幂等。独立本地 `import_trademark_excel` 保持兼容。详细决策见 ADR-017。
- **当前边界：** SaaS 单文件限制 9,000,000 字节、Multipart 请求限制 10 MiB，单次请求超时上限 60 秒；Adapter 发送稳定 `Idempotency-Key`，但上游去重支持仍待真实联调；不实现通用文件生命周期、分段上传或新文件元数据模型，不扩展 OBJ-01。当前 `agencyId`/`upstreamUserId` 是租户级静态映射，Connection 必须使用 `user_then_tenant_shared` fallback，Adapter 仅接受 `tenant_shared` Credential，不提供逐 SaaS Member 的上游身份映射；若业务要求逐成员授权，需要另行设计。真实仓库若常规处理超过 60 秒，需要另行设计异步契约。真实商标仓库凭证与身份映射未配置前，不得声称生产 E2E 已验收。

#### EXT-02：外部身份、KMS、模型与云存储 Provider 联调

- **任务目标：** 在目标部署环境中完成外部服务真实联调与能力差异验证。
- **具体实现范围：** OIDC/OAuth、KMS/Secret Manager、模型 Provider、OSS/S3/R2 真实环境验证。
- **涉及文件或模块：** 各 Provider Adapter、部署环境变量/Secret 配置、集成测试。
- **前置依赖：** AUTH-01、BE-05、BE-08、OBJ-01。
- **实现要求：** 供应商、区域、账户和预算等未确认项不得预设；Mock 与真实 E2E 分开报告；不在仓库或日志中暴露真实密钥。
- **验收标准：** 每个启用 Provider 有成功/失败能力矩阵、网络/权限配置和运维手册。
- **测试要求：** 真实测试租户/测试凭证端到端验证；超时、权限不足、配额、服务不可用和密钥轮换测试。
- **前置依赖任务：** AUTH-01、BE-05、BE-08、OBJ-01。
- **当前状态：** [进行中] 已确认本轮真实验收范围为 Auth0、本地部署 OpenBao Transit、Qwen 和阿里云 OSS（测试 Bucket：zy-file2026，测试对象限定 ext-02-acceptance/ 前缀）。2026-12-15 最新真实 Adapter Smoke（Run ID：`ext02-20261215013934-7f2b8ca7`）为 16 PASS / 1 FAIL / 0 SKIP：Qwen 正向、无效 Key/Model/endpoint、客户端超时均通过；OSS 对象生命周期、V4 签名下载、过期拒绝、受限 RAM 读取拒绝均通过；OpenBao 健康与受限 Token 拒绝通过，但独立 Key Rotation/Rewrap 失败（`KEY_UNAVAILABLE`），本轮按用户指示延期并保留失败证据，后续单独排查；该延期不阻塞本轮继续完成 EXT-02 的 Auth0 真实 Token 与客户端兼容性验收。Auth0 `auth01:negative` 于 2026-12-15 两次完成 Discovery/Issuer/JWKS 真实检查（911ms、1875ms，均 PASS）；最近一次仍有 6 项因测试 Token 未配置而 SKIP，未新增真实 Access Token 验证证据。标准 MCP SDK 历史正向记录、Claude Code、Claude Desktop、ChatGPT 逐客户端兼容性及完整撤销语义仍待本轮核验。Mock/CI 与真实 Provider E2E 分开记录。验收矩阵与操作步骤见 docs/EXT-02-PROVIDER-ACCEPTANCE.md、docs/EXT-02-RUNBOOK.md。

### I. 测试、安全与质量保障

#### QA-01：测试分层与测试数据工厂

- **任务目标：** 建立单元、集成、契约、安全、E2E 测试分层和可复用测试数据。
- **具体实现范围：** 测试运行器、PostgreSQL/Redis 测试依赖、Mock OIDC、外部 Provider Stub、测试 Tenant/用户/凭证/连接工厂。
- **涉及文件或模块：** `tests/unit`、`tests/integration`、`tests/contract`、`tests/e2e`、测试配置。
- **前置依赖：** INF-02、INF-04、DB-01。
- **实现要求：** Mock 测试不得标记为真实 E2E；测试数据隔离；敏感数据使用虚构值；并发测试可重复。
- **验收标准：** 本地和 CI 可稳定运行分层测试；失败报告可定位。
- **测试要求：** 测试框架自测、并行隔离、数据清理、重试稳定性和覆盖率报告。
- **前置依赖任务：** INF-02、INF-04、DB-01。
- **当前状态：** [进行中] 已提供用户/租户/连接/Provider/Tool/Skill/Task/File 合成数据工厂，输出通过领域校验器且使用 example.test 域名/随机 UUID；工厂自身测试通过。分层目录、PostgreSQL/Redis 测试依赖、Mock OIDC/Provider Stub、覆盖率报告和 DB seeding/清理工具尚未统一。
- **当前交付：** `tests/support/factories.ts`、`tests/qa-01-factories.test.ts`。
- **当前边界：** 尚未提供数据库级 seeding/清理工具；QA-02/QA-03 的集成与 E2E 环境仍待提供。

#### QA-02：多租户、凭证、工具执行与 SSRF 安全验证

- **任务目标：** 对架构安全红线建立自动化回归门禁。
- **具体实现范围：** RLS、租户越权、凭证泄露、user_first、OAuth Scope/Audience、SSRF、工具参数注入、审计脱敏和高风险操作确认。
- **涉及文件或模块：** 安全测试套件、相关模块测试和 CI。
- **前置依赖：** DB-03、BE-05、SEC-01、BE-07、AUTH-02。
- **实现要求：** 每条安全红线至少有自动化负向测试；不能仅靠代码审查或手工验证。
- **验收标准：** 安全用例纳入 PR 门禁；高风险缺陷阻断发布；测试报告可追溯。
- **测试要求：** 跨租户访问、凭证注入/回退、日志扫描、模型参数伪造、SSRF 绕过、撤销授权后访问。
- **前置依赖任务：** DB-03、BE-05、SEC-01、BE-07、AUTH-02。
- **当前状态：** [x] 已完成并通过验收。安全红线均有自动化负向测试并纳入 `test:unit` PR 门禁：跨租户 RLS（`database-rls.test.ts`）、租户伪造消息/越权（`task-02-db.test.ts`）、凭证不回显与 user_first（`be-05-credentials.test.ts`、`api-03-credentials-db.test.ts`）、OAuth Scope/Audience/撤销（`auth01-auth0.test.ts`、`mcp-01-internal-client.test.ts`）、SSRF/DNS/重定向（`sec-01-connector.test.ts`）、工具参数夹带身份字段（`be-07-tool-execution.test.ts`）、审计脱敏与高风险确认（`be-07-confirmation-db.test.ts`、`be-07-execution-db.test.ts`）。全量 239 项测试通过。
- **当前交付：** 上述安全回归套件与 CI 门禁；`scripts/auth01/standard-sdk-client.ts` 用于真实 MCP 客户端联调。
- **当前边界：** 真实外部身份平台、真实业务上游和生产网络环境的攻击面验证属于 QA-03/EXT-02。

#### QA-03：端到端回归与兼容性验收

- **任务目标：** 验证 SaaS 主流程和现有 MCP/Runtime/文件/商标能力的整体兼容。
- **具体实现范围：** 注册登录、租户切换、连接配置、凭证绑定、Provider BYOK、REST Tool、MCP Client 授权、Tool Call、OpenAPI 导入、文件操作和商标流程。
- **涉及文件或模块：** `tests/e2e`、现有 `tests/*`、测试部署环境。
- **前置依赖：** 对应业务/API/UI/外部集成任务。
- **实现要求：** Mock E2E 与真实外部系统 E2E 分开；记录环境、版本、测试数据和结果；不以单元测试替代完整链路。
- **验收标准：** 核心用户旅程通过；现有功能无不可接受回归；缺陷有分级和处置结论。
- **测试要求：** 正常流程、异常流程、权限拒绝、并发/重复提交、上游不可用和回滚演练。
- **前置依赖任务：** 相关业务/API/UI/外部集成任务。
- **当前状态：** [ ] 待开始

### J. 部署与运维

#### OPS-01：Web、MCP Server、Worker 容器化与环境部署

- **任务目标：** 建立两个核心应用部署单元和可独立扩缩容的 Worker 运行方式。
- **具体实现范围：** 多阶段 Docker、Node 24 运行时、Bun 构建、健康检查、非 root 用户、环境配置和启动命令。
- **涉及文件或模块：** `Dockerfile`、建议 `apps/*/Dockerfile`、`workers` 部署配置、CI/CD。
- **前置依赖：** INF-01、INF-02、INF-03。
- **实现要求：** Web 与 MCP Server 分开部署；Worker 与同版本代码/数据模型；MCP Server 不获得数据库/Redis/KMS/业务凭证访问权限。
- **验收标准：** 各部署单元可独立构建、启动、健康检查和滚动更新；配置缺失时安全失败。
- **测试要求：** 容器构建、启动/停止、健康检查、权限、信号处理和部署回滚测试。
- **前置依赖任务：** INF-01、INF-02、INF-03。
- **当前状态：** [x] 已完成并通过验收。Web/Worker/MCP Server 三个镜像均使用 Node 24 + Bun 构建成功；Web 镜像启动后 `/api/health/live` 返回 200；Worker 与 MCP Server 在缺少配置时安全失败（Worker `worker failed to start`、MCP `CONFIG_INVALID`），未泄漏密钥。修复了 Web 镜像引用未提升的 Next.js 二进制路径问题。生产编排、Secret 注入、迁移 Job 和回滚演练属于 OPS-02/03。
- **当前交付：** `deploy/Dockerfile.web`、`deploy/Dockerfile.worker`、`deploy/compose.example.yml`、根 `Dockerfile` 清单更新、`.dockerignore`、健康检查与 Web 启动命令修复。
- **当前边界：** 本机已验证镜像构建、Web 存活探针和缺失配置时的安全失败；滚动更新、生产 Secret 注入与多实例编排待 OPS-02/03。

#### OPS-02：PostgreSQL、Redis、对象存储与 KMS 运维

- **任务目标：** 建立生产基础设施的安全配置、备份、恢复、监控和容量管理。
- **具体实现范围：** PostgreSQL 备份/PITR/迁移窗口、Redis 持久化/高可用策略、OSS/S3/R2 权限策略、KMS 密钥轮换、告警和成本观测。
- **涉及文件或模块：** `deploy/`、`infra/`（按实际部署平台确定）、运维手册、监控配置。
- **前置依赖：** DB-01、TASK-02、OBJ-01、BE-05；云供应商和部署平台需确认。
- **实现要求：** 生产密钥不进仓库；最小权限；备份可恢复；Redis 不作为业务状态唯一来源；对象生命周期和迁移策略明确。
- **验收标准：** 备份恢复、密钥轮换、基础设施故障告警和恢复流程演练通过。
- **测试要求：** 恢复演练、Redis 不可用、对象存储权限失败、KMS 不可用、容量告警和灾难恢复演练。
- **前置依赖任务：** DB-01、TASK-02、OBJ-01、BE-05。
- **当前状态：** [ ] 待开始

#### OPS-03：发布、迁移、回滚与生产运行手册

- **任务目标：** 形成可重复的版本发布和生产故障处理流程。
- **具体实现范围：** 发布流水线、DB Migration Job、灰度/滚动策略、回滚条件、任务积压处理、审计与日志查询手册。
- **涉及文件或模块：** `.github/workflows/*`、`deploy/*`、`docs/runbooks/*`。
- **前置依赖：** OPS-01、OPS-02、QA-03。
- **实现要求：** 应用版本与迁移版本兼容；不可逆迁移需有前向修复方案；发布前检查备份和健康状态。
- **验收标准：** 可从测试环境完整演练发布、失败中止、回滚/前向修复和故障响应。
- **测试要求：** 发布演练、迁移失败、版本不兼容、Worker 任务积压和回滚验证。
- **前置依赖任务：** OPS-01、OPS-02、QA-03。
- **当前状态：** [ ] 待开始

## 五、任务依赖关系

以下为关键路径依赖图；完整依赖以各任务“前置依赖任务”为准。

```mermaid
flowchart TD
  INF01[INF-01 Node 24 + Bun] --> INF02[INF-02 Workspace]
  INF02 --> INF03[INF-03 Config / Logging]
  INF02 --> INF04[INF-04 CI Gates]
  INF03 --> DB01[DB-01 PostgreSQL + Drizzle]
  DB01 --> DB02[DB-02 Identity / Tenant Schema]
  DB02 --> DB03[DB-03 RLS / Tenant Tx]
  DB03 --> DB04[DB-04 Core Schema / Repository]
  DB04 --> DB05[DB-05 Data Migration]
  INF03 --> BE01[BE-01 Core / Contracts]
  BE01 --> BE02[BE-02 OIDC Identity]
  BE02 --> BE03[BE-03 Tenant / Membership]
  BE03 --> BE04[BE-04 Connections]
  BE03 --> BE05[BE-05 Credentials]
  BE01 --> SEC01[SEC-01 Connector Security]
  BE05 --> BE07[BE-07 Tool Execution]
  BE06[BE-06 Tool Registry] --> BE07
  SEC01 --> BE07
  DB04 --> TASK01[TASK-01 Outbox / Idempotency]
  TASK01 --> TASK02[TASK-02 BullMQ / Worker]
  BE07 --> BE09[BE-09 OpenAPI Import]
  TASK02 --> BE09
  BE05 --> BE08[BE-08 BYOK Runtime]
  BE07 --> MCP01[MCP-01 MCP Gateway]
  AUTH01[AUTH-01 OAuth AS] --> MCP01
  API01[API-01 API Contracts] --> API02[API-02 API Foundations]
  API02 --> API03[API-03 Business APIs]
  FE01[FE-01 Next.js Admin Base] --> FE02[FE-02 Tenant UI]
  FE01 --> FE03[FE-03 Connections UI]
  FE01 --> FE04[FE-04 Tools / OpenAPI UI]
  OPS01[OPS-01 Containers] --> OPS02[OPS-02 Infra Operations]
  OPS02 --> OPS03[OPS-03 Release / Runbooks]
```

### 关键依赖说明

1. **Node/Bun → Workspace → 配置/CI：** 工程工具链先稳定，避免后续所有 PR 重复迁移。
2. **PostgreSQL → Schema → RLS → Repository：** 先把无外键、中文注释、租户隔离的数据库约束落地，再开发业务数据访问。
3. **Core/Contracts → Identity → Tenant → Credentials：** 工具和连接执行依赖可信 TenantContext 与凭证安全边界。
4. **Connector Security + Credentials + Tool Registry → ToolExecutionService：** 统一执行入口是 REST、MCP、Runtime 的共同关键路径。
5. **任务记录/Outbox → BullMQ/Worker → OpenAPI 导入/对象迁移：** 队列不能先于权威任务状态和幂等机制上线。
6. **OAuth AS + 内部 API + ToolExecutionService → MCP 网关：** MCP Server 只负责协议和转发，不承担业务执行和基础设施访问。
7. **业务 API 完成后再做相应 UI：** 前端不能先定义与后端不同的契约。
8. **生产部署与运维在核心链路稳定后验收：** 容器基础可提前建设，但生产切换需依赖安全、备份、回滚和 E2E 证据。

## 六、推荐开发顺序

| 阶段 | 推荐任务 | 阶段交付物 |
|---|---|---|
| 0. 工程基线 | INF-01 → INF-02 → INF-03 → INF-04 | Node 24/Bun、Workspace、配置/日志、CI 门禁 |
| 1. 核心数据与领域骨架 | BE-01 → DB-01 → DB-02 → DB-03 → DB-04 | Contracts、PostgreSQL/Drizzle、无外键 Schema、RLS |
| 2. 身份与租户 | AUTH-01（先评估）→ BE-02 → BE-03 → AUTH-02 | OIDC、租户、成员、可信 TenantContext、授权策略 |
| 3. 凭证与网络安全 | BE-05 + SEC-01 → BE-04 | KMS/信封加密、凭证解析、连接管理、SSRF 防护 |
| 4. 工具执行关键路径 | BE-06 → BE-07 → API-01 → API-02 → API-03 | Tool Registry、统一执行服务、API 契约和核心接口 |
| 5. 队列与文件 | TASK-01 → TASK-02；OBJ-01 → OBJ-02；DB-05 | Outbox/Worker、对象存储 Provider、数据迁移 |
| 6. 模型与 MCP | BE-08；AUTH-01 → MCP-01；BE-10 | BYOK Runtime、MCP OAuth 网关、Skills |
| 7. 管理端 | FE-01 → FE-02/FE-03/FE-04/FE-05 | Next.js 管理端与业务页面 |
| 8. 业务接入和上线 | BE-09、EXT-01、EXT-02、QA-01/02/03、OPS-01/02/03 | OpenAPI/商标 Adapter、测试报告、生产发布能力 |

说明：各阶段可以在依赖满足后并行推进；表格是推荐顺序，不代表必须串行完成所有任务。AUTH-01 的供应商能力评估应尽早启动，但正式接入依赖身份平台选型和配置确认。

## 七、第一阶段建议先做的任务

建议先启动 **阶段 0：工程基线**，按独立 PR 交付：

1. **INF-01：Node.js 24 + Bun**（第一优先，独立 PR）。
2. **INF-02：Workspace 与应用边界**（确认目录和构建边界，保持现有 MCP/Runtime 可运行）。
3. **INF-03：配置、日志、错误和可观测性基础**。
4. **INF-04：CI 质量门禁**（可与 INF-02/INF-03 分批完成，但门禁规则须与当前能力匹配）。

阶段 0 验收后，再进入 BE-01 与 DB-01。不要在 INF-01 中顺带引入数据库、队列、Web 管理端或凭证业务代码。

## 八、主要风险与控制措施

| 风险 | 影响 | 控制措施 / 验收门禁 |
|---|---|---|
| 现有仓库与目标架构差距较大 | 一次性迁移导致 MCP/Runtime/文件/商标能力回归 | 先盘点、渐进迁移；每阶段保留旧行为回归测试 |
| Node/Bun 迁移与依赖兼容 | 安装、构建或 Docker 运行失败 | INF-01 独立 PR；锁定版本；干净环境安装和容器验证 |
| 无物理外键后的数据完整性 | 孤儿记录、跨租户引用、并发竞态 | 事务化校验、唯一索引、RLS、巡检和并发测试 |
| RLS 与连接池上下文泄漏 | 严重跨租户数据泄露 | 事务级 SET LOCAL、默认拒绝、连接池复用/并发测试 |
| 身份平台能力不满足 MCP OAuth 要求 | MCP Client 无法标准授权或撤销 | AUTH-01 先做能力矩阵；未确认前不绑定具体供应商实现 |
| 凭证管理或回退逻辑错误 | 凭证泄露、身份混用或越权 | KMS 信封加密、服务端解析、个人失效不回退、负向安全测试 |
| SSRF/DNS/重定向绕过 | 内网和云元数据暴露 | 保存与执行双重校验；DNS/IP/重定向逐跳校验 |
| BullMQ 与数据库状态不一致 | 任务丢失、重复执行、状态错误 | PostgreSQL Outbox 权威状态、幂等处理、任务尝试记录 |
| OSS 与 S3 API 差异 | Provider 切换时文件操作异常 | 独立 Adapter 合约测试；不假定 OSS 完全兼容 S3 |
| 数据迁移或对象迁移失败 | 文件/凭证/历史业务数据不可用 | 先盘点、备份、校验；分批迁移；切换前演练回滚 |
| API 契约与实现漂移 | 前后端联调失败、兼容性破坏 | OpenAPI 作为机器契约；Schema/类型/测试同步 |
| 外部服务、预算和区域尚未确认 | 计划依赖不可落地或成本超预期 | 不预设供应商和价格；真实 E2E 与 Mock 分开；单独确认部署参数 |
| 功能范围膨胀 | 迭代周期失控 | 计费支付/自动扣费、Service Account、未确认的业务 Adapter 不纳入当前确定范围 |

## 九、暂不纳入确定开发任务的事项

以下事项在现有决策中未被确认为当前阶段交付内容，不应擅自实现：

1. 支付、自动扣费和完整商业套餐结算；当前仅预留用量、配额和计费扩展能力。
2. Service Account 业务凭证模式；当前业务凭证策略为 user_first。
3. 具体 OIDC/OAuth、KMS、云厂商账户、部署区域和预算；需单独评估/确认。
4. 未在 SPEC 中明确的任意业务系统 Adapter；接入时逐个评审。
5. Provider 自动迁移历史对象；切换 Provider 不等于迁移对象，迁移必须显式执行。
6. 未经评审的微服务拆分、额外缓存/消息系统或替换现有 MCP 技术栈。

## 十、任务完成与验收规则

每个任务只有同时满足以下条件，才能标记为 `[x] 已完成并通过验收`：

1. 实现范围与 SPEC、技术设计、数据库/API 契约一致。
2. 相关代码、配置、迁移和中文注释已提交；所有业务代码修改同步更新 `docs/MCP_GUIDE.md`（如该文件不存在，应先确认是否创建/补齐）。
3. 单元、集成、契约、安全和适用的 E2E 测试通过；未执行的测试必须明确列出。
4. Build、类型检查、Lint、依赖安全检查和 Docker/CI 验证按任务范围通过。
5. 数据库任务必须验证无物理外键、表/字段中文 COMMENT、RLS、迁移升级与恢复。
6. API 任务必须有 OpenAPI 3.x、Zod/Contracts、成功和错误响应、权限/租户/幂等测试。
7. 外部服务任务必须区分 Mock 验证与真实服务联调，不得将 Mock 结果表述为生产联通。
8. PR 通过审查并合并后，再更新任务状态和验收证据；未验证实现标记为 `[待验证]`，阻塞项标记为 `[阻塞]`。

## 十一、计划评审确认项

开始开发前请确认：

- 是否接受阶段 0（Node.js 24 + Bun → Workspace → 配置/日志 → CI）作为第一阶段。
- 是否接受先完成领域核心和 PostgreSQL/RLS，再推进身份、凭证、工具执行的关键路径。
- 是否接受将管理端页面放在 API/领域服务基础之后分批开发。
- 是否有需要调整优先级的外部依赖、交付时间或业务范围。

**本计划待用户确认。在收到明确确认前，不启动任何开发任务。**
