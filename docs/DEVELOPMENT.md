# 本地开发环境

## 统一版本

- Node.js：24（项目唯一运行时版本）
- TypeScript Node 类型：`@types/node` 24.x，与运行时主版本对齐
- Bun：1.4.5（唯一包管理器、锁文件生成器和脚本执行工具）
- 依赖锁文件：根目录 `bun.lock`

请先安装 Node.js 24 和 Bun 1.4.5。仓库中的 `.nvmrc`、`.bun-version` 与 `package.json` 用于声明项目版本基线。

## 安装依赖

在仓库根目录执行：

```bash
bun install --frozen-lockfile
```

CI 和 Docker 构建必须使用冻结锁文件安装，禁止在验证流程中自动更新锁文件。

## 常用命令

```bash
# 开发模式
bun run dev

# TypeScript 构建
bun run build

# 完整测试（构建后使用 Node.js 24 的 node:test 执行）
bun run test

# 启动 MCP Server
bun run start

# 启动 Skill Runtime
bun run runtime:http
bun run runtime:cli
```

Bun 负责依赖管理和脚本调度；生产服务仍由 Node.js 24 运行，不以 Bun 替代 Node.js Runtime。

## 依赖安全审计

```bash
bun audit
```

审计发现漏洞时应评估受影响路径、修复版本和兼容性，不得通过跳过审计或忽略失败来获得绿色 CI。

## 变更依赖

修改 `package.json` 后，使用固定版本的 Bun 执行 `bun install` 更新 `bun.lock`，并提交二者。提交前重新执行：

```bash
bun install --frozen-lockfile
bun run test
bun audit
```

不得提交 `package-lock.json`、`npm-shrinkwrap.json` 或其他第二套依赖锁文件，也不得在 CI、Docker 或开发文档中使用 npm 安装流程。

> Bun 版本固定依据官方稳定版发布信息；本次工程基线采用 1.4.5，不使用浮动的 latest 或 canary。
