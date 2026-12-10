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
- `packages/config`：共享配置边界。
- `workers`：后台 Worker 进程边界。
- 根目录 `src/runtime`、`src/providers`、`src/skills` 暂时保留现有 Runtime；后续按对应任务渐进迁移。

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
bun run build:mcp-server    # MCP Server 独立构建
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
