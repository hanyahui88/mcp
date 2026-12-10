# MCP Server 使用与开发指南

## 服务边界

MCP Server 位于 `apps/mcp-server`，使用 Express 5 和官方 MCP SDK，独立运行并通过 Streamable HTTP 暴露协议。现有模型无关 Runtime、Provider 和 Runtime 侧 Skills 加载器暂存于根目录 `src/runtime`、`src/providers`、`src/skills/runtime.ts`，不在 INF-02 中重写。Runtime 通过 MCP Client 连接 MCP Server；MCP Server 不读取模型 Provider API Key。Skill 文档继续放在根目录 `skills/`。

## HTTP 端点

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/mcp` | MCP Streamable HTTP 协议入口 |
| GET | `/health` | 服务健康检查 |
| POST | `/api/files` | multipart/form-data 的 `file` 字段上传文件 |
| GET | `/auth` | 本机商标仓库授权页面，仅 loopback 访问 |
| POST | `/api/auth/token` | 保存本机 Token，仅 loopback 且校验 Origin |
| GET | `/api/auth/status` | 查询本机授权状态 |
| POST | `/api/auth/logout` | 清除本机授权，仅 loopback 且校验 Origin |

文件默认最大 20 MiB、有效期 2 小时；服务重启后内存中的 fileId 失效。Token 保存在服务端本机数据目录，不通过工具参数、Prompt 或模型上下文传递。公网监听时授权页面和写入/清除接口保持禁用。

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

配置来自仓库根目录 `.env`，示例见 `.env.example`。主要包括 `HOST`、`PORT`、`ALLOWED_HOSTS`、`WAREHOUSE_API_*`、`WAREHOUSE_IMPORT_*` 和 `UPLOAD_*`。Runtime 的 `MCP_SERVER_URL`、`MCP_BEARER_TOKEN`、`MODEL_PROVIDER` 及 Provider API Key 只供独立 Runtime 使用；MCP Server 不读取模型密钥。不得提交真实 Token 或 API Key。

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

默认监听 `127.0.0.1:8081`，MCP 地址为 `http://127.0.0.1:8081/mcp`。

## 兼容性约束

迁移必须保持既有 HTTP 路径、MCP Tools、Resources、Prompts、Skills、Elicitation、文件上传、商标导入和 Runtime 行为。INF-02 不实现 PostgreSQL/Drizzle、Redis/BullMQ、OIDC/OAuth、租户、凭证管理或统一工具执行服务。后续修改协议能力、端点、工具参数或 Skills 时，必须同步更新本指南和自动化测试。
