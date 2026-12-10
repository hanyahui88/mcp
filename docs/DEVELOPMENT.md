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
