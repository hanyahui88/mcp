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

> 当前上传接口是给本机或受控客户端使用的 HTTP 上传入口，不是 MCP 协议原生 File Uploads 扩展的实现。Claude Desktop 聊天附件自动直传需要客户端/协议支持或额外的本地上传桥接；目前不能保证自动发生。可先用 curl 或自建上传页面完成上传，再把 fileId 交给 MCP 工具联调。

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
2. 为 Claude Desktop 增加可用的本地上传桥接或确认其原生文件上传扩展支持。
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
