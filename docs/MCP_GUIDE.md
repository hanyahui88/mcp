# 商标仓库 MCP 服务使用与工作原理

## 1. 项目目标

本项目基于 Java 17、Spring Boot、Spring AI MCP Server，为 AI 客户端提供商标仓库 Excel 导入能力。文件先通过 HTTP multipart 上传到 MCP 服务端临时存储，再由 MCP 工具通过 fileId 引用文件，MCP 服务将文件转发给仓库后端。

当前导入接口：

- 后端地址：`http://127.0.0.1:30600`
- 请求路径：`/warehouse/warehouse/batchImport`
- 请求方式：POST
- 请求格式：multipart/form-data

> 重要：`file` 和 `type` 是当前配置的默认 multipart 字段名。必须根据后端 Controller 的实际参数名核对；如不一致，在 application.yaml 中修改。

## 2. MCP 是什么

MCP（Model Context Protocol，模型上下文协议）是 AI 应用与外部工具/数据服务之间的标准化通信协议。

- **MCP Host**：承载 AI 对话的应用，例如 Claude Desktop、Cursor。
- **MCP Client**：Host 内部负责连接 MCP Server、发现工具并发送调用请求的模块。
- **MCP Server**：本项目，向 AI 暴露可调用的工具。
- **Tool**：服务提供的具体能力，例如 `import_trademark_excel`。

模型理解用户意图并选择工具；MCP Server 执行工具代码；真正的数据导入由仓库后端完成。

## 3. 文件上传与导入流程

当前代码已将 MCP 工具的 Base64 参数改为 fileId 引用，服务端流程如下：

1. 客户端通过 `POST /api/files`，以 `multipart/form-data` 上传 Excel 二进制文件。
2. MCP 服务校验扩展名、文件大小和 Excel 文件签名，将文件保存到本机临时目录。
3. 服务端返回 `fileId`、文件名、大小和过期时间。
4. 调用 MCP 工具 `importTrademarkExcel(fileId, importType)`。
5. `ExcelMcpTools` 根据 fileId 读取服务端临时文件。
6. `WarehouseImportClient` 将文件以 multipart/form-data 转发到仓库 batchImport 接口。
7. MCP Server 将仓库响应返回给 MCP 客户端。

**上下文占用说明：** Excel 二进制内容不再作为 Base64 工具参数传给模型。MCP 工具调用只需要 fileId 和 importType。客户端如何把聊天附件送到 `/api/files`，取决于客户端是否支持相应文件上传能力；不能仅凭服务端有上传接口就假设 Claude Desktop 会自动上传附件。

## 4. HTTP 文件上传接口

接口：`POST http://127.0.0.1:8081/api/files`

请求格式：`multipart/form-data`

文件字段名：`file`

仅支持 `.xls`、`.xlsx`，默认最大 20 MB。

使用 curl 测试：

```bash
curl -X POST http://127.0.0.1:8081/api/files \
  -F "file=@/absolute/path/to/trademarks.xlsx"
```

成功响应示例：

```json
{
  "fileId": "服务端返回的 UUID",
  "fileName": "trademarks.xlsx",
  "sizeBytes": 123456,
  "expiresAt": "2026-12-08T12:00:00Z"
}
```

将响应中的 `fileId` 作为 MCP 工具参数：

- `fileId`：上传接口返回的 UUID。
- `importType`：商标导入类型，例如“中圆商标”。

> 当前上传接口是给本机或受控客户端使用的 HTTP 上传入口，不是 MCP 协议原生 File Uploads 扩展的实现。项目已增加 macOS 本地文件选择上传桥接（见第 12 节）：用户通过系统文件选择窗口选择文件，桥接上传并返回 fileId；它不会自动读取 Claude 聊天输入框中的附件缓存。也可以继续使用 curl 或自建上传页面。

## 5. 当前提供的工具

### ping

检查 MCP 服务是否正常运行。

### importTrademarkExcel

参数：

| 参数 | 含义 | 示例 |
|---|---|---|
| fileId | `POST /api/files` 返回的文件 ID | UUID |
| importType | 导入类型 | 中圆商标 |

工具不再接收 fileName 或 contentBase64。文件内容留在 MCP 服务端，不进入工具参数。

## 6. MCP 服务配置

配置文件：`src/main/resources/application.yaml`

当前使用 Streamable HTTP：

- 服务监听地址：`127.0.0.1:8081`
- MCP endpoint：`http://127.0.0.1:8081/mcp`
- 文件上传 endpoint：`http://127.0.0.1:8081/api/files`
- 传输协议：`STREAMABLE`

本地启动：

```bash
./gradlew clean test
./gradlew bootRun
```

可在支持 Streamable HTTP 的 MCP 客户端中配置服务地址 `http://127.0.0.1:8081/mcp`。客户端具体配置格式因产品而异。

## 7. 仓库接口与文件存储配置

配置文件：`src/main/resources/application.yaml`

```yaml
warehouse:
  api:
    base-url: http://127.0.0.1:30600
    batch-import-path: /warehouse/warehouse/batchImport
    connect-timeout: 5s
    read-timeout: 10m
  import:
    file-field: file
    type-field: type
    max-file-size: 20MB
    storage-directory: ./data/uploads
    file-ttl: 2h
    cleanup-interval: 10m
```

字段说明：

- `base-url`：仓库后端基础地址。
- `batch-import-path`：批量导入接口路径。
- `file-field`：后端接收文件的 multipart 参数名，默认 file。
- `type-field`：后端接收导入类型的 multipart 参数名，默认 type；后端不需要类型字段时设置为空字符串。
- `max-file-size`：MCP 接受的最大文件大小。
- `storage-directory`：服务端临时文件目录，默认 `./data/uploads`。
- `file-ttl`：文件引用有效期，默认 2 小时。
- `cleanup-interval`：过期文件清理周期，默认 10 分钟。
- `connect-timeout` / `read-timeout`：连接和读取超时。

上传文件的元数据当前保存在内存中，服务重启后此前的 fileId 将失效；磁盘中的残留文件需要部署清理策略。生产环境建议进一步使用持久化元数据、对象存储、用户隔离和任务状态管理。

## 8. 网络与 Docker 注意事项

`127.0.0.1` 永远指当前进程所在网络命名空间。

- MCP 和仓库后端都直接运行在宿主机：可以使用 127.0.0.1:30600。
- MCP 运行在 Docker，仓库后端运行在宿主机：通常需要使用 host.docker.internal（Linux 还需配置 host-gateway）。
- MCP 和仓库后端都在 Docker 网络：使用后端容器的服务名和容器端口，不要使用 127.0.0.1。
- 当前 MCP 服务绑定在 127.0.0.1，只允许本机连接。如需其他机器访问，需要调整监听地址，并在反向代理或网关上配置身份认证、访问控制和 HTTPS。

## 9. 安全与限制

- MCP 工具只应在用户明确要求导入时调用。
- 上传接口当前没有身份认证，不要未经保护就暴露到公网或不可信网络。
- 服务端只使用随机 UUID 作为存储文件名，不直接使用用户文件名构造路径。
- 当前对扩展名、大小和 Excel 文件签名做基础校验；这不能替代恶意文件扫描、内容解析安全检查和后端业务校验。
- fileId 当前是内存映射中的随机引用，不是身份认证凭证；生产环境需要绑定用户/会话并实施访问控制。
- 临时文件默认 2 小时过期，定时任务每 10 分钟清理一次。
- 文件上传后不再经过模型上下文，但 MCP Server 仍会在调用仓库接口时读取文件到服务端内存；当前转发客户端使用 byte[]，后续可优化为流式转发。
- 当前实现不等于 MCP 协议原生 File Uploads 扩展，也不保证 Claude Desktop 聊天附件自动上传。
- 当前后端响应原样作为文本返回，后续可根据实际响应 JSON 结构整理成功条数、失败条数和错误明细。

## 10. 正式联调前必须确认

1. 文件 multipart 字段名是否为 `file`。
2. 是否需要传入导入类型字段，字段名是否为 `type`，值是否接受“中圆商标”。
3. 接口是否还需要认证请求头、Cookie 或其他业务参数。
4. 后端响应 JSON 的成功标识、成功数量、失败数量和错误明细字段。
5. batchImport 是否同步完成，还是仅创建异步任务。
6. Claude Desktop 当前版本和连接方式是否具备附件上传到自定义 HTTP endpoint 的能力。

这些参数应以仓库后端 Controller 和实际接口契约为准，不能仅凭 MCP 侧推断。

## 11. Claude 新一代 MCP 能力学习路线

参考 Anthropic 关于 Skills over MCP、Tasks 和文件上传等能力的介绍。需要区分 Claude 客户端支持、MCP 协议定义和 Spring AI 当前实现，不能仅升级依赖就认为全部自动可用。

| 能力 | 作用 | 在本项目中的落地目标 | 当前状态 |
|---|---|---|---|
| Tools | 执行业务动作 | Excel 导入、商标查询、导入任务查询 | 已有基础导入工具 |
| Resources | 提供可读取的数据 | 商标类型、字段映射、接口说明、导入模板 | 待实现 |
| Prompts | 提供可复用提示模板 | 导入前检查、商标数据分析、失败数据解释 | 待实现 |
| Skills over MCP | 向 Claude 分发工作流知识 | 发布商标导入、数据校验等 SKILL.md | 待实现，需验证客户端扩展支持 |
| Tasks | 长时间任务后台执行 | 大 Excel 导入返回 taskId，支持查询进度/结果 | 待实现 |
| Elicitation | 向用户征求补充输入或确认 | 导入类型不明确时询问；高风险操作前确认 | 待实现 |
| File Uploads | 客户端将文件本体传给 MCP Server | 让客户端附件绕过模型上下文直传 | 原生扩展待实现；当前已有普通 HTTP 上传入口 |
| Progress | 报告执行进度 | 展示解析、校验、提交、完成等阶段 | 待实现 |
| MCP Apps | 交互式界面 | 导入预览、字段映射、失败明细面板 | 后续扩展 |
| Tool Search | 按需发现工具 | 工具规模扩大后再启用 | 后续评估 |
| Authentication | 身份认证和授权 | 远程部署增加认证、角色权限和审计 | 生产前必须完成 |

### 推荐开发顺序

1. 完成普通 HTTP 文件上传与 fileId 引用联调。
2. 验收 Claude Desktop 本地上传桥接；后续再评估原生文件上传扩展支持。
3. 实现 MCP Resources 和 Prompts。
4. 使用 Skills over MCP 发布商标导入工作流知识。
5. 将耗时导入改为 Tasks，并增加 Progress。
6. 实现 Elicitation，让关键参数通过结构化交互确认。
7. 使用 MCP Apps 提供导入预览、映射和错误明细。
8. 补充认证授权、幂等、审计、限流、重试、任务持久化和监控。

### 兼容性说明

- Skills over MCP 是独立扩展，不等同于普通 MCP Resource。
- Tasks、Elicitation、File Uploads 需要客户端和服务端都支持相应协议能力。
- 当前项目使用 Spring AI 2.1.0 和 `protocol: STREAMABLE`。切换协议版本或实现扩展前，必须确认 Claude Desktop 及连接方式支持对应能力。
- 当前普通 HTTP 上传接口只是本项目自定义的文件接收 API，不应宣称已经实现 MCP 原生 File Uploads 扩展。

### 学习资料

- [Anthropic：Skills over MCP, Tasks and more](https://claude.com/resources/articles/skills-over-mcp-tasks-and-more)
- [MCP Skills Extension](https://skills.extensions.modelcontextprotocol.io/)
- [Spring AI MCP 文档](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-modern-server-boot-starter-docs.html)


## 12. Claude Desktop 本地文件上传桥接（macOS）

### 12.1 方案与边界

Claude Desktop 支持启动本机 stdio MCP Server。本项目增加独立 Node.js MCP Server 作为本地上传桥接：它打开 macOS 系统文件选择窗口，让用户选择 Excel，再将文件二进制以 multipart/form-data 上传到 Java 服务的 POST /api/files。上传成功后只返回 fileId、文件名、大小和过期时间，不返回文件内容、Base64 或本地完整路径。

这不是读取 Claude 聊天输入框附件的内部缓存。用户需要在系统文件选择窗口中再次选择本地文件。这样不依赖 Claude Desktop 暴露附件缓存路径，也不会把 Excel 内容放进模型工具参数。

两个 MCP Server 分工：

- trademark-warehouse：Java Spring AI Streamable HTTP MCP，提供 importTrademarkExcel(fileId, importType)。
- trademark-warehouse-local-upload：Claude Desktop 启动的本地 Node.js stdio MCP，提供 select_and_upload_excel()。

### 12.2 完整流程

1. 启动 Java MCP 服务，确认本机 127.0.0.1:8081 可访问。
2. 用户在 Claude 中提出导入 Excel 的请求。
3. Claude 调用本地工具 select_and_upload_excel。
4. macOS 弹出系统文件选择窗口，用户选择并确认 Excel。
5. 本地桥接校验文件并直接上传二进制到 Java 的 POST /api/files。
6. 本地桥接只向 Claude 返回 fileId 和文件元数据。
7. Claude 调用 Java MCP 工具 importTrademarkExcel(fileId, importType)。
8. Java 服务读取临时文件并转发到仓库 batchImport 接口。

### 12.3 安装本地桥接

要求 macOS、Node.js 20 或更高版本。

在项目根目录执行：

~~~bash
cd desktop-bridge
npm install
node --version
which node
~~~

which node 输出的是本机 Node 可执行文件路径。Claude Desktop 是图形界面应用，可能不会继承 shell 中 nvm 初始化后的 PATH，因此建议在配置中使用绝对路径。项目脚本也必须使用绝对路径。

### 12.4 Claude Desktop 配置

macOS 配置文件：

~~~text
~/Library/Application Support/Claude/claude_desktop_config.json
~~~

保留原有 mcpServers 中的其他配置，并合并以下两个服务。将 Node 路径和项目路径替换为本机实际绝对路径：

~~~json
{
  "mcpServers": {
    "trademark-warehouse": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://127.0.0.1:8081/mcp"
      ]
    },
    "trademark-warehouse-local-upload": {
      "command": "/绝对路径/到/node",
      "args": [
        "/绝对路径/到/mcp/desktop-bridge/src/index.js"
      ],
      "env": {
        "MCP_UPLOAD_URL": "http://127.0.0.1:8081/api/files",
        "MCP_MAX_FILE_SIZE_BYTES": "20971520",
        "MCP_UPLOAD_TIMEOUT_MS": "120000"
      }
    }
  }
}
~~~

保存后完全退出并重新启动 Claude Desktop。在 Connectors/本地 MCP 工具列表中确认同时出现本地上传工具和 Java 导入工具。不要用示例覆盖已有的其他 MCP Server 配置。

### 12.5 本地桥接配置

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| MCP_UPLOAD_URL | http://127.0.0.1:8081/api/files | Java 文件上传接口 |
| MCP_MAX_FILE_SIZE_BYTES | 20971520 | 本地最大文件字节数，默认 20 MiB |
| MCP_UPLOAD_TIMEOUT_MS | 120000 | 上传超时，默认 2 分钟 |

本地桥接不接收模型提供的任意文件路径，而是弹出系统文件选择窗口。仅支持 xls/xlsx，且默认最大 20 MiB。MCP stdio 的 stdout 专用于协议消息，日志写入 stderr。

### 12.6 手工测试与排错

启动 Java 服务：

~~~bash
./gradlew bootRun
~~~

正常情况下由 Claude Desktop 自动启动本地桥接。单独诊断时：

~~~bash
cd desktop-bridge
npm install
npm start
~~~

程序会等待 MCP stdio 输入，不是命令行交互程序。建议从 Claude Desktop 调用工具进行端到端测试。

排错顺序：

1. 确认 Java 服务已启动。
2. 确认 Claude Desktop 配置中的 Node 和 index.js 路径存在。
3. 确认 Node 版本至少为 20。
4. 确认 macOS 允许文件选择器访问所选文件。
5. 确认文件格式、签名和大小符合要求。
6. 确认上传成功返回 fileId。
7. 使用刚返回的 fileId 调用导入工具，且文件尚未过期。

### 12.7 安全边界

- 本地桥接通过 stdio 工作，不额外开放 TCP 监听端口。
- 默认只上传到本机回环地址 127.0.0.1。
- 用户通过系统文件选择窗口明确选择文件；桥接不扫描目录，也不允许模型任意指定本地路径。
- 文件内容、Base64 和本地完整路径不会作为工具结果返回给模型。
- Java /api/files 当前没有身份认证，只应在 localhost 和可信本机使用，不要暴露公网。
- fileId 是短期文件引用，不是身份凭证，默认有效期 2 小时。
- 用户仅把文件拖入 Claude 聊天输入框，不代表本地桥接能够读取该附件；当前方案要求在文件选择窗口中重新选择。

## 13. 项目决策、完成情况与待办清单

### 13.1 已确定的项目约束

- GitHub 仓库：https://github.com/hanyahui88/mcp。
- 开发分支：main。
- Java 17、Spring Boot 4.2.0、Spring AI 2.1.0。
- Java MCP 使用 Streamable HTTP，端点 /mcp，默认监听 127.0.0.1:8081。
- 商标仓库接口：http://127.0.0.1:30600/warehouse/warehouse/batchImport。
- 默认 multipart 字段为 file 和 type，必须与仓库后端 Controller 的实际参数一致。
- Excel 默认最大 20 MB。
- 最终目标是 Claude 调用本地选择上传工具，文件二进制直传服务端，导入工具只传 fileId 和 importType。

### 13.2 已完成（代码已提交，尚不代表本机验收通过）

| 事项 | 状态 | 说明 |
|---|---|---|
| Java MCP 基础服务 | 已实现 | Spring Boot + Spring AI，Streamable HTTP |
| 商标 Excel 导入 | 已实现 | multipart 转发仓库 batchImport |
| RestClient.Builder Bean 问题 | 已修复并提交 | 改用 RestClient.builder()，提交 e990534 |
| 服务端文件上传 | 已实现 | POST /api/files |
| 临时文件存储 | 已实现 | 默认 ./data/uploads，UUID 文件名 |
| 文件校验 | 已实现 | xls/xlsx 扩展名、文件签名、20 MB |
| fileId 导入 | 已实现 | 工具参数改为 fileId/importType，不再接收 Base64 |
| 过期文件清理 | 已实现 | 默认 2 小时有效，每 10 分钟清理 |
| macOS 本地上传桥接 | 已提交 | Node.js stdio MCP、系统文件选择器、multipart 直传 |
| Claude Desktop 双 MCP 配置 | 已写入文档 | Java MCP + 本地上传桥接 |
| MCP 学习路线 | 已写入文档 | Tools、Resources、Prompts、Skills、Tasks、Elicitation、File Uploads、Progress、MCP Apps、Tool Search、Authentication |

### 13.3 最近相关提交

以下提交均在 main 分支：

- e990534：修复 RestClient.Builder Bean 缺失。
- 15bd6bf：新增服务端临时文件存储。
- 3dc6451：新增 HTTP multipart 上传接口。
- e4c2e48：导入工具改为接收 fileId。
- efd6367：启用过期文件定时清理。
- 6d52a4f：增加文件上传配置。
- 20ea6df：更新服务端文件上传文档。
- 600c187：新增本地桥接 Node 项目依赖配置。
- 3e2dfe4：新增本地桥接忽略规则。
- 637dd56：新增 macOS 文件选择与上传 MCP 工具。

### 13.4 尚待完成/验收

| 优先级 | 待办 | 验收标准 |
|---|---|---|
| P0 | Java 本机构建和启动 | 用户 Mac 上 ./gradlew clean test 与 ./gradlew bootRun 成功 |
| P0 | Node 本地桥接安装 | npm install 成功，Node >=20 |
| P0 | Claude Desktop 双 MCP 接入 | 工具列表同时出现本地上传和 Java 导入工具 |
| P0 | 文件选择与上传联调 | 选择 Excel 后取得 fileId，工具参数不包含文件内容 |
| P0 | 仓库真实导入联调 | 使用 fileId/importType 导入成功并核对后端结果 |
| P1 | 核对仓库 multipart 契约 | 确认 file/type 字段、认证、额外参数和响应格式 |
| P1 | 上传接口身份认证 | 防止本机其他进程或网页滥用上传接口 |
| P1 | fileId 用户/会话隔离 | 文件引用只能由授权会话使用 |
| P1 | 文件元数据持久化 | 解决服务重启后 fileId 失效 |
| P1 | 孤儿文件清理 | 清理服务重启后遗留的临时文件 |
| P1 | 流式转发 | 避免 byte[] 读取整个文件造成额外内存占用 |
| P2 | Tasks + Progress | 大文件导入返回 taskId，支持进度和结果查询 |
| P2 | 导入预览和校验 | 导入前查看行数、字段映射和错误 |
| P2 | Resources / Prompts / Skills | 发布商标类型、字段规范和可复用工作流 |
| P2 | Elicitation | 类型不明确或高风险操作时向用户确认 |
| P2 | MCP Apps | 交互式导入预览、任务状态和失败明细 |
| P2 | 原生 File Uploads 扩展 | 客户端和服务端支持时再评估替换本地选择器 |

### 13.5 已知问题与风险

1. Java 和 Node 代码尚未在用户 Mac 完成端到端实测。
2. 本地桥接目前仅支持 macOS AppleScript 文件选择器。
3. 本地桥接要求用户重新选择文件，不会自动读取聊天输入框附件缓存。
4. Java 上传元数据保存在内存，服务重启后此前 fileId 失效。
5. 清理任务只知道当前进程登记的文件；重启后磁盘残留文件需要额外清理。
6. Java 转发目前使用 byte[]，文件会占用服务端内存。
7. Java 上传接口没有身份认证，当前只适合 localhost。
8. 尚未确认仓库后端 multipart 字段是否确实为 file 和 type。
9. 尚未确认 batchImport 是同步执行还是创建后台任务。
10. 尚未运行真实 Excel 导入测试；不能将“代码已提交”描述为“构建和联调已通过”。

### 13.6 每次开发后的文档维护要求

每完成一个功能或修复，都应同步更新本节：已完成事项和提交 SHA、未完成事项和验收标准、配置/接口契约变化、测试结果、已知风险。只有真实构建、测试或联调通过，才能将事项标记为“已验收”。
