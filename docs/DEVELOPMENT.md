# 本地开发环境

## 统一版本

- Node.js：24（唯一运行时）
- Bun：1.4.5（唯一包管理器、锁文件生成器和脚本工具）
- TypeScript：5.9.x
- 锁文件：根目录 `bun.lock`

请安装 Node.js 24 和 Bun 1.4.5；`.nvmrc`、`.bun-version` 与根 `package.json` 声明版本基线。

## Workspace 结构

- `apps/web`：Next.js App Router，承载后续管理端、SaaS API 和 BFF。
- `apps/mcp-server`：独立 Express 5 + 官方 MCP SDK 服务。
- `packages/core`：领域核心与 Ports 边界。
- `packages/contracts`：跨应用共享契约边界。
- `packages/config`：共享配置 Schema、环境变量解析与启动校验。\n- `packages/contracts`：跨应用统一错误码和 API 错误响应契约。\n- `packages/observability`：Request ID、W3C Trace Context、结构化日志和敏感字段脱敏。
- `workers`：后台 Worker 进程边界。
- 根目录 `src/runtime`、`src/providers`、`src/skills` 暂时保留现有 Runtime；INF-03 不负责搬迁，后续按独立迁移任务渐进处理。

依赖方向为应用/Worker → Packages。Domain Core 不依赖 Next.js、Express、Drizzle 或 BullMQ。INF-02 只建立边界，不提前实现数据库、租户、身份、凭证和队列业务。

## 安装依赖

```bash
bun install --frozen-lockfile
```

CI 和 Docker 必须使用冻结锁文件安装。

## 常用命令

在仓库根目录执行：

```bash
bun run dev                 # MCP Server 开发模式
bun run build:mcp-server    # MCP Server 独立构建（自动构建共享依赖包）
bun run build               # 构建全部 Workspace
bun run test                # 全部构建 + Node.js node:test 回归
bun run start               # 启动 MCP Server
bun run runtime:http        # 启动现有 Skill Runtime HTTP
bun run runtime:cli -- "请检查 MCP 服务状态"
```

也可指定 Workspace：

```bash
bun run --cwd apps/web dev
bun run --cwd apps/web build
bun run --cwd apps/mcp-server build
```

MCP Server 根脚本固定仓库根目录为工作目录，以兼容现有 `data/uploads`、`data/credentials` 和环境变量相对路径。

## 依赖安全审计

```bash
bun audit
```

不得通过跳过审计或忽略失败来获得绿色 CI。

## 变更依赖

修改任一 Workspace 的 `package.json` 后，在仓库根目录使用固定版本 Bun 执行 `bun install` 更新 `bun.lock`。提交前执行：

```bash
bun install --frozen-lockfile
bun run test
bun audit
```

禁止提交 npm 或其他第二套锁文件。Bun 负责依赖和脚本，生产服务仍由 Node.js 24 运行。


## CI 质量门禁

CI 与本地统一使用以下命令：

```bash
bun run lint
bun run build:shared
bun run typecheck
bun run test
bun audit
```

- `lint`：使用固定版本 Biome 2.3.8 检查应用、共享包、Worker、旧 Runtime 和测试代码。
- `build:shared`：先构建共享包，供 TypeScript Workspace 类型解析使用。
- `typecheck`：分别检查根 Runtime、Web、MCP Server、共享包和 Worker 的 TypeScript 项目。
- `test`：构建全部 Workspace 并运行 Node.js `node:test` 回归测试。
- `bun audit`：检查锁文件中的依赖漏洞；CI 将审计文本作为提交关联的 Artifact 保存 14 天。

GitHub Actions 对 Web、MCP Server、Worker 执行独立构建矩阵，并保留 MCP Server Docker 构建。CI 还会向 Biome 提交故意无效的 TypeScript 片段，确认 Lint 命令确实以非零状态拒绝无效输入。

数据库 COMMENT 覆盖率和 Migration 检查将在数据库 Schema/迁移任务引入后再加入，不在数据库尚不存在时执行空检查。

### 将 CI 设为合并必需检查

在 GitHub 仓库 Settings → Rules → Rulesets（或 Branch protection rules）中，为 `main` 配置必需状态检查：

- 必需检查名称：`Required CI Gate`
- 规则目标：`main`
- 要求 PR 通过必需检查后才能合并；建议同时禁止直接推送到 `main`。

工作流中的 `Required CI Gate` 汇总 Lint、类型检查、回归测试、依赖审计、Workspace 构建矩阵和 Docker 构建结果。任何上游任务失败、取消或跳过，汇总检查都会失败。

仓库分支规则属于 GitHub 仓库管理设置，不由工作流文件自动创建。完成该规则配置后，CI 失败才能在 GitHub 层面真正阻止合并。

## PostgreSQL 与 Drizzle（DB-01）

PostgreSQL 是 SaaS 主数据层。数据库连接包位于 `packages/database`，使用 `postgres.js` 连接池和 Drizzle ORM；数据库连接仅由 Web / Worker 等可信服务端使用，MCP Server 不得直接连接 PostgreSQL。

配置变量：

- `DATABASE_URL`：运行时数据库连接字符串，必须使用 `postgres://` 或 `postgresql://`。
- `DB_POOL_MAX`：连接池最大连接数，默认 10。
- `DB_IDLE_TIMEOUT_SECONDS`：空闲连接回收秒数，默认 20。
- `DB_CONNECT_TIMEOUT_SECONDS`：连接建立超时秒数，默认 10。
- `DB_MAX_LIFETIME_SECONDS`：连接最大生命周期秒数，默认 1800。
- `DATABASE_URL_TEST`：仅用于数据库集成测试的独立数据库 URL；未设置时数据库集成测试会跳过。

命令：

```bash
bun run db:generate       # 根据 Drizzle Schema 生成新的版本化迁移
bun run db:migrate        # 执行尚未应用的 Drizzle 迁移
bun run build:database    # 构建数据库 Workspace
bun run test              # 完整测试；CI 使用临时 PostgreSQL 17 服务
```

迁移文件位于 `packages/database/migrations`。已提交迁移只允许追加新版本，不得修改历史文件。当前 DB-01 只建立空库可执行的基线迁移，不创建业务表；身份和租户 Schema 由 DB-02 实现。禁止创建物理外键（Drizzle `references()/foreignKey()` 与 SQL `REFERENCES` 均禁止）。

数据库测试仅连接显式配置的 `DATABASE_URL_TEST`，并在测试专用 Schema 中执行迁移、回滚验证和清理；不要将生产数据库配置为测试 URL。

测试库创建与清理（必须使用专用测试管理员连接；数据库名必须以 `_test` 结尾）：

```bash
bun run db:test:create   # 幂等创建 DATABASE_NAME_TEST 指定的测试库
bun run db:migrate       # 执行迁移
bun run test             # 执行数据库与应用回归测试
bun run db:test:drop     # 强制断开测试库会话并删除测试库
```

`DATABASE_ADMIN_URL` 必须连接到 `postgres` 等管理库，不能连接目标测试库；测试库生命周期脚本拒绝非 `*_test` 名称。CI 在 PostgreSQL 17 临时服务中创建测试库，并通过 always-run 清理步骤删除它。

## 核心身份与租户 Schema（DB-02）

DB-02 新增五张 PostgreSQL 表：`users`、`external_identities`、`tenants`、`tenant_members`、`tenant_invitations`。OIDC 身份使用 `issuer + subject` 唯一匹配；邮箱仅为快照/邀请信息。所有表和列必须有中文 COMMENT，数据库中不创建物理外键。新增迁移只允许追加到 `packages/database/migrations`，并同步 Drizzle Schema 与迁移 Journal。

运行数据库集成测试前设置独立的 `DATABASE_URL_TEST`。测试会在该数据库内创建临时 Schema、执行从 DB-01 baseline 到当前版本的完整迁移，验证唯一约束、中文 COMMENT 覆盖率、无外键和迁移失败回滚，结束后删除临时 Schema。CI 使用一次性 PostgreSQL 17 服务执行相同验证。


## PostgreSQL RLS 与租户事务上下文（DB-03）

DB-03 新增 `packages/database/src/tenant-context.ts` 与 `packages/database/src/integrity.ts`，并追加迁移 `0002_tenant_rls.sql`。

- 租户选择前使用 `withUserContext(database, userId, callback)` 仅读取当前用户自己的成员关系；完成成员资格校验后，使用 `withTenantContext(database, tenantId, callback)` 包裹租户数据库操作；租户上下文通过事务内参数化 `set_config(..., true)` 设置，不得使用连接级 `SET`。
- RLS / FORCE RLS 已覆盖当前已落地的租户表 `tenants`、`tenant_members`、`tenant_invitations`。缺失上下文默认拒绝。后续 DB-04 每新增一张带 `tenant_id` 的租户表，必须在同一迁移中增加 RLS Policy 和隔离测试。
- 应用运行时角色必须为非 SUPERUSER、非 BYPASSRLS，且与迁移/维护角色分离。RLS 上下文必须由服务端认证和成员授权后构造；自定义 GUC 不是防 SQL 注入机制。
- `assertUserExists`、`assertTenantExists`、`assertTenantMemberExists` 用于在同一事务内校验逻辑引用；`inspectIdentityTenantIntegrity` 由受控维护角色执行，检查无物理外键模式下的孤儿引用。
- CI 数据库测试会创建临时非特权应用角色，验证跨租户隔离、事务结束清理、连接池复用、并发连接隔离和维护巡检权限。
