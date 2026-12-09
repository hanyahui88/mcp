# 商标仓库 MCP 项目指南

## 1. 技术路线与迁移决策

项目 MCP 服务端已迁移为 **Node.js 22 + TypeScript + 官方 MCP TypeScript SDK v2**。旧 Java / Spring AI 源码、Gradle 构建文件和本地 Node 桥接程序已从 main 分支移除。商标仓库业务后端仍保持原有服务，不在本次迁移范围内。

| 层次 | 技术 | 职责 |
|---|---|---|
| MCP 协议层 | Node.js 22、TypeScript、@modelcontextprotocol/server 2.4.0 | MCP Tools、Resources、Prompts、Skills、Streamable HTTP |
| HTTP 上传层 | Express 5、Multer 2 | 接收 multipart Excel 文件 |
| 临时文件层 | Node fs/promises | 文件校验、UUID 命名、TTL 清理 |
| 商标业务后端 | 现有商标仓库 API | 真正解析 Excel、校验并写入商标数据 |
| 数据层 | 由商标仓库后端负责 | PostgreSQL、OpenSearch 等 |

**边界：** 本仓库负责 MCP 接入、文件临时存储和调用商标仓库 API；Excel 的业务解析和数据库写入仍由现有商标仓库后端完成。此次迁移不是把商标仓库整个业务系统重写成 Node.js。

## 2. 当前 Node 技术栈

- Node.js：22 或更高版本
- TypeScript：5.9.3
- MCP Server SDK：@modelcontextprotocol/server 2.4.0
- MCP Express adapter：@modelcontextprotocol/express 2.0.2
- MCP Node adapter：@modelcontextprotocol/node 2.1.2
- Express：5.1.0
- Multer：2.5.0
- Zod：4.6.7

使用 SDK v2 新包，不再在新代码中导入旧的 @modelcontextprotocol/sdk 1.x。SDK v2 对应 2026-07-28 MCP 协议修订版；Skills over MCP 已由 2.4.0 提供扩展实现。

## 3. 本地开发

要求 Node.js 22+ 和 npm。

```bash
npm install
cp .env.example .env
npm run build
npm run dev
```

生产启动：

```bash
npm run build
npm start
```

服务默认监听 127.0.0.1:8081：

- MCP Streamable HTTP：`http://127.0.0.1:8081/mcp`
- 文件上传：`http://127.0.0.1:8081/api/files`
- 本机授权页面：`http://127.0.0.1:8081/auth`
- 健康检查：`http://127.0.0.1:8081/health`

日志输出到 stderr，不向 stdout 写普通日志，避免破坏 stdio MCP 通道。当前默认部署模式为 Streamable HTTP。注意：`createMcpExpressApp()` 已经安装 `express.json()`，因此 `/mcp` 路由必须使用 `app.all("/mcp", (req, res) => void nodeMcpHandler(req, res, req.body))` 将已解析的请求体传给 `toNodeHandler`；不能直接挂载 `app.all("/mcp", toNodeHandler(handler))`，否则 Express 消耗请求流后 SDK 会收到空请求体并报 `Parse error: Invalid JSON`。

### Claude Desktop（本机开发）

本服务监听本机 HTTP Streamable MCP。Claude Desktop 的本地配置使用 stdio 进程，因此通过 `mcp-remote` 将本地 stdio 客户端连接转发到 HTTP MCP 端点；这只是协议传输代理，不会读取 Claude 聊天附件，也不会替代 `/api/files` 上传接口。

macOS 配置文件：`~/Library/Application Support/Claude/claude_desktop_config.json`。先在终端执行 `which npx`，建议把结果中的绝对路径写入 `command`，避免 GUI 启动时找不到 npx。合并下面的 server 项，不要覆盖已有的 `mcpServers`：

```json
{
  "mcpServers": {
    "trademark-warehouse": {
      "command": "/绝对路径/npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://127.0.0.1:8081/mcp",
        "--allow-http"
      ]
    }
  }
}
```

开发时先启动 `npm start`，再完全退出并重启 Claude Desktop。在 Settings → Developer 中确认服务状态；打开工具列表应看到 `ping` 和 `import_trademark_excel`。可先让 Claude 调用 `ping`，不要直接用真实 Excel 测试导入。

> 注意：`mcp-remote` 是第三方 stdio↔HTTP 代理，需要首次运行时通过 npx 下载。使用本机明文 HTTP 时才加 `--allow-http`，不要把这个配置原样用于公网服务。

## 4. 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| HOST | 127.0.0.1 | 监听地址；公网部署需配置 HTTPS、认证和允许的 Host |
| PORT | 8081 | HTTP 端口 |
| ALLOWED_HOSTS | 空 | 非 localhost 监听时允许的 Host，逗号分隔 |
| WAREHOUSE_API_BASE_URL | http://127.0.0.1:30600 | 商标仓库后端地址 |
| WAREHOUSE_API_BATCH_IMPORT_PATH | /warehouse/warehouse/batchImport | 批量导入接口 |
| WAREHOUSE_IMPORT_FILE_FIELD | file | 后端 multipart 文件字段名 |
| WAREHOUSE_IMPORT_TYPE_FIELD | type | 后端导入类型字段名；空字符串表示不传 |
| WAREHOUSE_API_TIMEOUT_MS | 600000 | 后端接口整体请求超时 |
| UPLOAD_STORAGE_DIRECTORY | ./data/uploads | 临时文件目录 |
| UPLOAD_MAX_FILE_SIZE_BYTES | 20971520 | 最大上传字节数，默认 20 MiB |
| UPLOAD_FILE_TTL_MS | 7200000 | 文件有效期，默认 2 小时 |
| UPLOAD_CLEANUP_INTERVAL_MS | 600000 | 清理间隔，默认 10 分钟 |

仓库后端 multipart 字段名仍需以其 Controller 和实际接口契约核对。当前默认沿用旧 Java 实现中的 file/type。

## 5. 上传与导入接口

### 5.1 上传

`POST /api/files`，请求类型 `multipart/form-data`，文件字段 `file`。

```bash
curl -X POST http://127.0.0.1:8081/api/files \
  -F "file=@/absolute/path/to/trademarks.xlsx"
```

成功响应示例：

```json
{
  "fileId": "UUID",
  "fileName": "trademarks.xlsx",
  "sizeBytes": 123456,
  "expiresAt": "2026-12-08T12:00:00.000Z"
}
```

不限制文件扩展名和文件签名，允许上传 Excel、ZIP 及其他业务文件；仍校验文件名、非空内容和大小。文件以随机 UUID 命名写入临时目录，权限设为仅当前用户可读写。具体文件类型是否可导入，由商标仓库后端校验。

### 5.2 MCP 工具

- `ping`：检查服务。
- `import_trademark_excel(fileId, importType)`：根据 fileId 读取服务端文件，使用 multipart/form-data 转发到商标仓库后端。

导入工具只接收 fileId 和导入类型，不接收 Excel 内容或 Base64。工具执行前会通过 MCP Elicitation 请求用户确认；用户拒绝或取消时不会调用仓库后端。确认后才读取服务端文件并转发。文件内容不会作为 MCP 工具参数发送给模型；服务端仍会读取文件并将它发送给业务后端。客户端请求进度时，工具会报告读取文件、提交后端、后端返回三个阶段。

### 5.3 网络拓扑

如果 Node MCP 和商标仓库后端都运行在宿主机，默认的 127.0.0.1:30600 可用。如果 MCP 在 Docker 中，而后端在宿主机，应使用 host.docker.internal 或 Docker host-gateway。如果两个服务在同一 Docker 网络，使用后端容器服务名和容器端口。

## 6. MCP 能力实现状态

| 能力 | 当前状态 | 说明 |
|---|---|---|
| Tools | 已迁移基础功能 | ping、import_trademark_excel |
| Resources | 已迁移基础功能 | trademark://import-guide |
| Prompts | 已迁移基础功能 | trademark_excel_import |
| Skills over MCP | 已接入 SDK 扩展 | skills/trademark-import/SKILL.md；由 SDK Skills Extension 发布（attach API 当前标记为 experimental） |
| Streamable HTTP | 已实现代码 | SDK v2 createMcpHandler + Express adapter；`createMcpExpressApp()` 已内置 `express.json()`，路由必须将 `req.body` 传给 `toNodeHandler`，否则客户端 POST 会因请求流已被解析而收到 `-32700 Invalid JSON` |
| File Uploads extension | 尚未实现 | 目前 /api/files 是自定义 multipart HTTP 接口，不是 MCP 原生 `io.modelcontextprotocol/files` 扩展；SDK v2.4.0 文档已有低层支持说明，但 Claude 文件传输要求目录收录的 connector、精确匹配 URL、2026-07-28、HTTPS 公网 host 审批和账号开通，localhost / 手动添加 URL 不满足要求 |
| Tasks | 尚未接入 | TypeScript SDK v2.4.0 没有内置 2026 Tasks receiver，但提供实验性的 `ServerExtension` / 自定义方法注册机制，可据官方 `io.modelcontextprotocol/tasks` 规范自行实现 `tools/call` 任务化、`tasks/get`、`tasks/update`、`tasks/cancel`。需要持久化 taskId 和状态；睡眠 demo 可先用内存存储，但不能作为生产实现 |
| Elicitation | 已实现并通过 CI | 导入工具先请求用户明确确认；2026-07-28 使用 input_required，兼容旧协议通过 SDK legacy shim |
| Progress | 已实现并通过 CI | 通过 notifications/progress 报告读取文件、提交后端、返回结果三个阶段；不会伪造后端内部处理百分比 |
| Authentication | 已实现本机手动 Token 授权代码，待本机验收 | URL Elicitation 打开 /auth；Token 以 Qdstoken 请求头发送；凭证文件 0600/目录 0700；不等于磁盘加密 |
| 持久化上传元数据 | 待实现 | 当前 fileId 元数据保存在内存 |


## 7. 模型无关 MCP Skills 平台（方案 C）

本项目已确定采用 **标准 MCP Skills 发布 + 独立模型无关 Skill Runtime** 的双轨架构。目标是既保留标准 MCP 客户端直接连接 MCP Server 的能力，也通过独立 Runtime 让 Qwen、DeepSeek、Claude 等不同模型使用同一套 Skill。

### 架构职责

- **MCP Server**：负责发布 Skills、Tools、Resources、Prompts；执行业务参数校验、认证、授权、用户确认和副作用控制。不负责选择模型，也不保存模型供应商 API Key。
- **Skill Runtime**：作为 MCP Client 连接 Server，负责 Skills 发现、匹配、加载、上下文构造、模型调用和 MCP Tool 执行编排。
- **Provider Adapter**：隔离不同模型 API 的请求/响应差异。Qwen、DeepSeek 和 OpenAI-compatible API 是目标接入对象，但必须逐一通过真实 API 集成测试后才能标记为已验证。
- **Skill**：提供任务指引，不是权限凭证。加载 Skill 不会绕过 Tool 的认证、授权和用户确认。

模型本身通常不直接连接 MCP Server；由 Runtime/MCP Client 处理协议交互，再把必要的 Skill 指令和工具结果交给模型。不同客户端是否能直接加载服务端 Skills，取决于客户端是否实现对应 Skills 扩展，不能仅凭服务端已发布就推断所有客户端均支持。

详细架构、协议边界、安全要求、中文注释规范和分阶段实施计划见 [模型无关 MCP Skills 平台架构决策](./SKILL_RUNTIME_ARCHITECTURE.md)。

### 当前实现状态

- MCP Server 已使用官方 SDK Skills Extension 加载 `skills/trademark-import/SKILL.md` 并执行 `skills.attach(server)`。
- 当前 MCP smoke test 已覆盖 Tools、Resources、Prompts、导入确认和 Progress。
- **Skills discovery/get 自动化测试尚未实现**，不能把现有 Prompt 测试视为 Skills 协议验收。
- 独立 Skill Runtime、Provider Adapter、Qwen/DeepSeek 模型接入尚未实现。
- Claude Code + 第三方 API 中转 + Qwen 的原生 Skill 加载能力不能仅凭版本号推断；需依据客户端实际支持条件验证。Runtime 将提供不依赖 Claude Code 原生 Skill 机制的替代路径。

### 目标目录结构（规划）

```text
src/
├── skills/       # Skills 发现、加载与匹配
├── runtime/      # Agent 执行循环、上下文构造、工具执行
└── providers/    # 模型适配接口及 Qwen、DeepSeek 等 Provider
```

以上为目标规划，不代表目录或功能已实现。实施时按阶段提交并逐项验收。

### 代码注释要求

后续新增或修改的代码、接口、类型、测试必须提供充分准确的中文注释，说明模块职责、关键参数/返回值、业务流程、安全边界、协议兼容原因和重要断言。无需为显而易见的简单语句添加冗余注释；注释必须与实现一致，且不得包含密钥或 Token。具体规范见架构决策文档。

### 本轮 Runtime 核心实现进展

本轮已开始落地模型无关 Runtime 的第一阶段：

- 新增 `src/skills/runtime.ts`：通过官方 `SkillsClient` 发现并读取远端 Skill，不手工实现协议请求；读取时由 SDK 校验文件摘要和 frontmatter。
- 新增 `src/runtime/types.ts`：定义与模型厂商无关的消息、工具、响应、Provider 和 Tool Executor 契约。
- 新增 `src/runtime/agent.ts`：实现有最大轮数限制的模型工具调用循环；只允许调用显式声明的工具，并在每轮调用前检查取消信号。
- 新增 `tests/runtime.test.js`：使用 Mock Provider 验证工具调用循环、拒绝未声明工具和基础 Skill 匹配。
- 更新 `tests/mcp-smoke.test.js`：通过官方 `SkillsClient` 验证服务端能力声明、`skills/list`、`SKILL.md` 读取和 SDK 摘要验证。

当前 Runtime 是可测试的核心骨架，不包含真实 Qwen/DeepSeek API Provider，也未提供完整 CLI/HTTP Agent 入口。真实模型 API 的工具调用行为必须单独联调后才能标记为支持。

本轮 GitHub Actions Node 22 CI Run #80 已通过：TypeScript 构建成功，Skills 协议 Smoke Test、Runtime Mock Provider 测试和原有文件存储测试全部通过（Node Test 汇总 6 项通过，0 项失败）；npm audit 报告 0 vulnerabilities。

## 8. Claude 文件上传的真实限制


必须区分三件事：

1. Claude 聊天界面允许用户附加文件。
2. MCP Server 提供普通 HTTP multipart 上传接口。
3. Claude 客户端支持 MCP File Uploads 扩展并将附件字节通过扩展定义的带外通道发送给服务器。

前两项并不自动意味着第三项成立。Node.js 语言或 SDK v2 本身不能让 Claude 客户端获得尚未开放的文件传输能力。

截至 2026-12-08，MCP 官方 File Uploads and Downloads 扩展仍是实验性草案，官方尚无参考实现。Anthropic 在 2026-11-24 表示 File Uploads 将逐步推出；但当前帮助中心明确指出：文件传输 Beta 只适用于目录内已支持文件传输的连接器，用户自行添加的自定义连接器和 MCP Server 暂不支持。故本项目即使实现草案协议，也不能保证 Claude Desktop 当前会把聊天附件直接传给本项目。当前可用方式仍是独立上传页面/API，或等待 Claude 对自定义 MCP 的文件传输开放。

后续当 Claude 对自定义 MCP Server 开放文件传输、MCP 文件扩展稳定且 SDK 支持后，再按正式扩展协议增加 FileInput 参数、上传握手和带外传输；不要用普通 URL/fileId 参数伪装成原生扩展。

## 9. 安全与可靠性

- 默认只监听 127.0.0.1，不要未经认证就改为 0.0.0.0 或公网暴露。
- 当前 Token 手动授权入口仅支持服务绑定 localhost/127.0.0.1 的本机开发模式；公网部署前必须重新设计 HTTPS、身份认证、授权、上传限流、审计和文件访问隔离，不得直接暴露本机明文授权流程。
- 授权流程：用户在商标仓库登录页登录后，从浏览器 Console 执行 `copy(localStorage.getItem("Qdstoken"))`，再粘贴到 MCP 的 `/auth` 页面。Token 不经过 MCP Tool 参数、Prompt、URL 或工具结果；`/api/auth/status` 只返回授权布尔值，`/api/auth/logout` 清除凭证。
- Token 存储在 `data/credentials/warehouse-token`，目录权限 0700、文件权限 0600，并由 .gitignore 排除。该方式是本机文件权限保护，不是静态加密；多人共享主机或生产环境应改用操作系统密钥链/密钥管理服务。
- 商标后端请求使用 `Qdstoken: <token>` 请求头。后端返回 401/403 时清除本机凭证并提示重新授权；不会自动重试导入，避免重复写入。
- 上传接口当前无身份认证；fileId 是短期引用，不是身份凭证。
- 上传层不限制扩展名或文件签名，允许任意业务文件；仍限制文件大小并清理文件名。业务后端必须自行校验实际文件类型和内容，生产环境仍需恶意文件扫描。
- 当前上传元数据保存在内存。服务重启后旧 fileId 失效，启动时会清理无法恢复映射的孤儿文件。
- 当前文件导入转发仍需将文件读入 Node 进程内存；20 MiB 限制用于控制内存占用。后续可改为流式转发。
- 导入属于有副作用操作，当前工具标记为 destructive；生产前需与业务后端确认幂等键和重复导入语义。
- 请求超时不能证明后端未执行成功。超时后应先查询业务结果，避免盲目重复导入。

## 10. 目录结构

```text
mcp/
├── src/
│   ├── config.ts
│   ├── file-storage.ts
│   ├── warehouse-client.ts
│   ├── mcp-server.ts
│   └── index.ts
├── skills/
│   └── trademark-import/
│       └── SKILL.md
├── docs/
│   └── MCP_GUIDE.md
├── package.json
├── tsconfig.json
├── Dockerfile
├── .dockerignore
├── .env.example
└── tests/
```

## 11. 迁移任务跟踪

**Node.js 构建、文件存储单元测试及 MCP Streamable HTTP 客户端 smoke test 已通过 GitHub Actions Run #46。** 测试还验证了 Elicitation 用户确认/拒绝、Progress 阶段通知，以及拒绝时不调用仓库 API。尚未证明用户 Mac 上 Claude Desktop 已实际连接，也未验证真实仓库导入。npm audit 曾发现 Multer 2.0.2 和 Zod 4.2.1 两个 high severity 漏洞，已升级到 2.5.0 和 4.6.7；升级后 CI 审计步骤未再输出漏洞条目，构建和 4 项测试通过。

### 已完成（代码已写入仓库，尚待本机/CI 验证）

- [x] 建立 Node.js + TypeScript 项目配置。
- [x] 固定官方 MCP TypeScript SDK v2.4.0 依赖。
- [x] 迁移临时文件存储、文件名/大小校验、TTL 清理；上传层不限制扩展名或签名。
- [x] 迁移 POST /api/files multipart 上传接口。
- [x] 迁移商标仓库 multipart API 调用和超时控制。
- [x] 迁移 ping、商标导入 Tool。
- [x] 增加商标导入 Resource 和 Prompt；Prompt 参数 Schema 使用完整 `z.object()` 形式。
- [x] 增加商标导入 SKILL.md，并接入 SDK Skills Extension。
- [x] 增加 Node Streamable HTTP 入口。
- [x] 增加 Node 22 多阶段 Dockerfile 和 .dockerignore。
- [x] 删除 desktop-bridge，不再要求安装独立 Node 桥接程序。
- [x] 停止把 desktop-bridge 作为目标架构。

### 待完成

- [x] GitHub Actions Node 22 环境执行 npm install、npm test 成功（Run #46）。
- [ ] 用户 Mac 本机安装依赖、构建并启动验证。
- [ ] 验证 URL Elicitation 客户端能力、浏览器授权、真实仓库 Qdstoken 请求头和 401/403 失效处理。
- [ ] 验证 ZIP 与其他扩展名文件可上传，并确认后端支持对应文件类型。
- [x] 修复 npm audit 报告的 2 个 high severity 依赖漏洞（Multer 2.5.0、Zod 4.6.7）；升级后审计无漏洞条目。
- [x] 增加文件存储单元测试和 GitHub Actions Node CI 工作流。
- [x] 增加 MCP Streamable HTTP 客户端 smoke test，验证工具/资源/提示词发现及 ping 调用。
- [x] 确认商标后端认证请求头名称为 Qdstoken；真实 Controller 参数名和响应结构仍待联调。
- [ ] 在 Claude Desktop 实际连接本机 MCP，验证工具可见和调用。
- [ ] 端到端验证上传、fileId、导入成功/失败。
- [x] 从 main 分支移除旧 Java / Gradle 项目文件及 desktop-bridge。
- [ ] 增加 Dockerfile、Compose、CI 和部署文档。
- [ ] 增加持久化文件元数据、启动恢复和文件孤儿清理。
- [ ] 优化大文件流式上传和转发。
- [ ] Tasks：跟进官方 TypeScript 服务端适配器；在支持前不伪造 `io.modelcontextprotocol/tasks` 能力。
- [x] Progress：使用 SDK v2 `ctx.mcpReq.notify` 和 `notifications/progress` 报告实际阶段节点。
- [x] Elicitation：按 2026-07-28 `inputRequired` / `acceptedContent` / `inputResponse` 实现导入前确认和拒绝处理。
- [ ] 跟踪 Claude File Uploads Beta：目前用户自定义 MCP Server 不在支持范围内。
- [ ] 待客户端开放自定义 MCP 文件传输且扩展稳定/SDK 支持后，实现 MCP 原生 File Uploads。
- [ ] 正式远程部署前重新设计 OAuth/Token 认证、用户隔离、审计和限流；当前仅实现 localhost 手动授权。

### 最新协议实现调研（2026-12-08）

- MCP 2026-07-28 已将 Tasks 定义为 `io.modelcontextprotocol/tasks` 扩展，不再使用 2025-11-25 的旧 Tasks 核心 API。
- TypeScript SDK v2 移除了旧 experimental Tasks API；官方 `@modelcontextprotocol/ext-tasks` 包当前提供 requester 客户端 API、2025 receiver，不等于已提供 2026 server-side task receiver。
- 本项目下一步先实现 SDK 已支持的 Progress 与 Elicitation；Tasks 采用官方服务端实现可用后再接入，或在单独评审后开发符合规范的 adapter。
- 官方 File Uploads 仍是实验草案；Claude 文件传输 Beta 当前不支持用户自行添加的自定义 MCP Server。

### 每次开发后的维护要求

1. 先检查 main 分支最新代码，避免覆盖用户的新提交。
2. 修改代码后运行构建、测试和必要的接口联调。
3. 明确区分“代码已提交”“构建通过”“单元测试通过”“端到端验收通过”。
4. 同步更新本指南及相关架构文档的已完成、待完成和风险，不得把未测试功能写成已验收。
5. 重要技术决策记录原因、协议/SDK 版本和官方依据。
6. 新增或修改代码、接口、类型和测试时，必须添加充分准确的中文注释，说明职责、关键参数/返回值、业务步骤、安全边界和非直观实现原因；避免逐行冗余注释，确保注释与实现同步。


## 12. 独立模型无关 Skill Runtime（阶段 2/3 实现）

Runtime 已增加以下可运行模块：

- `src/providers/openai-compatible.ts`：Chat Completions 兼容协议适配器，负责消息、工具 Schema、assistant tool_calls 和 tool 结果的序列化/反序列化。
- `src/providers/qwen.ts`：Qwen 百炼 OpenAI 兼容 Chat Provider。
- `src/providers/deepseek.ts`：DeepSeek Chat Completions Provider；默认显式关闭思考模式，避免思考模式下需要跨轮保存并回传 `reasoning_content`，而当前通用消息契约不承载该厂商专有字段。
- `src/runtime/connect.ts`：官方 MCP Client + Streamable HTTP Transport 连接工厂，支持可选 MCP Bearer Token。
- `src/runtime/mcp-tool-executor.ts`：调用远端 MCP Tool 并归一化文本结果。
- `src/runtime/service.ts`：发现/匹配 Skill、读取远端 Tools 清单并运行 Agent。
- `src/runtime/cli.ts`：交互式 CLI，用户必须明确输入 yes 才能通过导入确认；URL 授权由用户在浏览器完成。
- `src/runtime/http.ts`：独立 HTTP API（默认 127.0.0.1:8090），无交互 UI 时所有 Elicitation 默认 cancel，不会自动批准副作用操作。
- `src/runtime/provider-factory.ts`：从环境变量创建 Provider。
- `tests/providers.test.js`：使用模拟 HTTP 响应测试模型协议映射，不调用真实模型。

### 启动配置

在 MCP Server 运行的基础上，复制 `.env.example` 中 Runtime 配置并填写模型 Key。不要把真实 Key 提交到仓库或粘贴到聊天中。

Qwen：
```bash
MODEL_PROVIDER=qwen
QWEN_API_KEY=...
QWEN_MODEL=qwen-plus
QWEN_BASE_URL=https://<WorkspaceId>.<region>.maas.aliyuncs.com/compatible-mode/v1
```

DeepSeek：
```bash
MODEL_PROVIDER=deepseek
DEEPSEEK_API_KEY=...
DEEPSEEK_MODEL=deepseek-flash
DEEPSEEK_BASE_URL=https://api.deepseek.com
```

CLI：
```bash
npm run build
npm run runtime:cli -- "检查商标仓库 MCP 服务是否正常"
```

HTTP：
```bash
npm run runtime:http
curl -X POST http://127.0.0.1:8090/api/agent \
  -H 'Content-Type: application/json' \
  -d '{"message":"检查 MCP 服务状态"}'
```

HTTP 入口仅适合本机/受控内网集成；公网部署前必须补齐 TLS、身份认证、限流、审计和用户隔离。HTTP 入口没有确认 UI，因此商标导入等需要用户确认的操作会被取消。CLI 是当前可执行导入确认流程的入口。

### 当前兼容边界与验收状态

- Qwen 适配器依赖阿里云百炼 OpenAI 兼容 Chat Completions 接口；Base URL 必须按 Workspace ID 和地域填写。
- DeepSeek 适配器依赖官方 Chat Completions 接口；当前明确使用非思考模式。
- 两者均使用标准 function tool calling 子集；不承诺 Responses API、流式输出、图像/文件输入、DeepSeek 思考模式 reasoning_content 等能力。
- Provider 的自动化测试只证明协议转换和工具调用历史格式，不证明真实服务商可用。
- 必须在部署者自己的环境配置 Key 后分别执行真实 API 联调；CI 不读取或要求提交真实密钥。
- 真实商标导入仍需由用户在 CLI 明确确认，MCP Server 的 Qdstoken 不进入模型上下文。


### Claude Provider 补充

已增加 `src/providers/claude.ts`，直接适配 Anthropic 原生 Messages API（`POST /v1/messages`），不是把 Claude 当成 OpenAI 兼容接口处理。该适配器负责 system 字段、`input_schema` 工具定义、assistant `tool_use` block 与 user `tool_result` block 的消息转换。配置项为 `MODEL_PROVIDER=claude`、`ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL`，可选 `ANTHROPIC_BASE_URL`。

新增 `tests/claude-provider.test.js` 覆盖 Claude 原生工具调用消息往返，`tests/runtime-mcp.test.js` 使用官方 InMemoryTransport 验证 MCP Client Tool Executor。测试仍使用 Mock/内存服务，不等于真实 Claude API 或真实商标仓库导入验收。


### 自动化测试补充

Claude Provider 的消息顺序测试覆盖 Runtime 内部消息映射到 Anthropic 对话消息后的真实索引顺序；MCP Executor 使用内存 MCP Server 验证工具调用与错误处理。CI 结果以 PR 最新提交对应的 Actions 为准。


## 13. 模型通用接入、流式响应与 DeepSeek 思考模式

### 通用模型接入

新增 `MODEL_PROVIDER=openai-compatible` 通用 Provider。凡是兼容 OpenAI Chat Completions function calling 子集的服务商，通常只需配置：

```bash
MODEL_PROVIDER=openai-compatible
OPENAI_COMPATIBLE_API_KEY=...
OPENAI_COMPATIBLE_MODEL=模型名称
OPENAI_COMPATIBLE_BASE_URL=https://服务商地址/v1
```

无需为每个兼容模型新增 TypeScript 代码。若服务商使用 Anthropic Messages、OpenAI Responses 或其他非兼容协议，则需要对应协议适配器；不能仅通过修改 Base URL 假设协议兼容。

### 流式输出

- OpenAI Chat Completions 兼容 Provider（包括 Qwen、DeepSeek 和通用兼容 Provider）支持 SSE 流式响应。
- CLI 自动逐段打印最终回答；不支持 stream 的 Provider 自动回退非流式请求。
- HTTP 新增 `POST /api/agent/stream`，使用 SSE 的 `token`、`done`、`error` 事件。
- 模型流式工具调用参数会先按 index 拼接完整，完成 JSON 解析和工具名校验后才调用 MCP Tool；不会把不完整 JSON 传给工具。
- DeepSeek reasoning_content 不通过 CLI/SSE 暴露，只作为多轮工具调用的协议续接字段保存。

### DeepSeek 思考模式

```bash
MODEL_PROVIDER=deepseek
DEEPSEEK_API_KEY=...
DEEPSEEK_MODEL=deepseek-flash
DEEPSEEK_THINKING_ENABLED=true
DEEPSEEK_REASONING_EFFORT=high # low / high / max
```

思考模式默认开启。关闭时设置 `DEEPSEEK_THINKING_ENABLED=false`。启用时 Provider 保存响应中的 `reasoning_content`，并在后续携带 tools 的请求中回传；不得只保存普通 content，否则 DeepSeek 思考模式下的多轮工具调用可能被 API 拒绝。

### 当前协议支持边界

- Qwen / DeepSeek / OpenAI-compatible：支持 Chat Completions SSE 与 function tool calling；具体服务商是否完整支持工具流式调用仍需真实 API 验证。
- Claude 原生 Messages Provider：支持 Anthropic Messages SSE，解析 text_delta 与 tool_use/input_json_delta；thinking_delta 不向 UI 暴露。
- DeepSeek 思考内容只在内部按 API 协议续接，不对用户端展示。
- Mock SSE 和 reasoning round-trip 测试不等于真实模型 API E2E。


Claude 流式补充：Claude Provider 现支持 Anthropic Messages SSE。CLI/HTTP 共用 Agent 流式回调；Claude 的 tool_use 输入 JSON 分片在收齐后才会执行。新增 Mock SSE 测试验证文本增量及工具参数拼接。

## 13. MCP Server 与模型适配器彻底解耦（2026-12-09）

### 必须遵守的运行边界

- **MCP Server 是独立服务**：`npm start` 只启动 MCP Server，不导入 `src/runtime/provider-factory.ts`、`src/providers/*`，也不读取 `MODEL_PROVIDER`、任何模型 API Key 或模型 Base URL。
- **模型适配器是可选能力**：Qwen、DeepSeek、Claude、OpenAI-compatible 只由独立 Runtime 入口使用。未设置 `MODEL_PROVIDER` 时，Provider Factory 返回 `undefined`，不会默认选择 Qwen，也不会在启动时校验模型凭证。
- **MCP 能力不依赖模型**：MCP Server 的 Tools、Resources、Prompts、Skills、文件上传、商标后台鉴权和 Elicitation 均可在没有任何模型 API Key 的情况下运行。
- **Runtime 的无模型模式**：Runtime 可不配置模型凭证而启动；`GET /api/skills` 通过 MCP Client 发现并读取远端 Skills，`GET /api/runtime/status` 返回 `mcp-client-only`。这两个接口不调用模型。
- **模型任务按需启用**：`POST /api/agent` 和 `POST /api/agent/stream` 只有在显式设置 `MODEL_PROVIDER` 并提供所选 Provider 的必需配置后才能运行。未启用时返回 HTTP 503 和明确提示，不影响 MCP Server。
- **凭证隔离**：模型 API Key 只应配置在独立 Runtime 进程环境中；不得复制到 MCP Server 的生产环境变量、MCP Tool 参数、Skill 正文、日志或模型上下文。

### 启动方式

只运行 MCP Server（不需要任何模型 Key）：

```bash
npm install
cp .env.example .env
npm run build
npm start
```

可选启动 Runtime（同样可以先不配置模型 Key）：

```bash
npm run runtime:http
# 查询 Runtime 模式
curl http://127.0.0.1:8090/api/runtime/status
# 发现 MCP Server 发布的 Skills
curl http://127.0.0.1:8090/api/skills
```

只有需要 Runtime 自己调用模型时，才在 Runtime 进程环境中取消注释并配置对应供应商变量，例如 `MODEL_PROVIDER=deepseek` 和 `DEEPSEEK_API_KEY`。这些变量不是 MCP Server 的配置项。

### 回归约束

新增 `tests/provider-factory.test.js` 验证未设置 `MODEL_PROVIDER` 时不创建 Provider，只有显式选择供应商后才校验对应 Key；同时检查编译后的 MCP Server 入口不包含 Provider Factory、供应商适配器或模型密钥环境变量引用。
