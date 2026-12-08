# 商标仓库 MCP 服务使用与工作原理

## 1. 项目目标

本项目基于 Java 17、Spring Boot、Spring AI MCP Server，为 AI 客户端提供商标仓库 Excel 导入能力。用户在支持 MCP 的客户端上传 Excel，并表达“上传中圆商标”等明确指令后，AI 客户端调用 MCP 工具，由 MCP 服务将文件转发给仓库后端。

当前导入接口：

- 后端地址：`http://127.0.0.1:30600`
- 请求路径：`/warehouse/warehouse/batchImport`
- 完整地址：`http://127.0.0.1:30600/warehouse/warehouse/batchImport`
- 请求方式：POST
- 请求格式：multipart/form-data

> 重要：`file` 和 `type` 是当前配置的默认 multipart 字段名。必须根据后端 Controller 的实际参数名核对；如不一致，在 application.yaml 中修改。

## 2. MCP 是什么

MCP（Model Context Protocol，模型上下文协议）是 AI 应用与外部工具/数据服务之间的标准化通信协议。

可以把它理解为 AI 的“标准工具插座”：

- **MCP Host**：承载 AI 对话的应用，例如 Claude Desktop、Cursor 或其他 MCP 客户端。
- **MCP Client**：Host 内部负责连接 MCP Server、发现工具并发送调用请求的模块。
- **MCP Server**：本项目，向 AI 暴露可调用的工具。
- **Tool**：服务提供的具体能力，例如 `import_trademark_excel`。

MCP 不负责替代大模型，也不负责决定业务规则。模型理解用户意图并选择工具；MCP Server 执行工具代码；真正的数据导入仍由仓库后端完成。

## 3. 一次导入如何工作

1. 用户在 AI 客户端上传 `trademarks.xlsx`。
2. 用户说：“上传中圆商标”。
3. AI 根据用户指令和客户端提供的文件，确定要调用 `import_trademark_excel`，并将文件名、文件 Base64 内容、导入类型组织成工具参数。
4. MCP Client 通过 Streamable HTTP 协议向本服务的 `/mcp` 端点发送工具调用。
5. `ExcelMcpTools` 校验扩展名、Base64、文件大小和 Excel 文件签名。
6. `WarehouseImportClient` 将文件封装为 multipart/form-data。
7. MCP Server 请求仓库后端的 batchImport 接口。
8. 后端执行实际导入并返回响应。
9. MCP Server 将 HTTP 状态和后端响应返回给 AI 客户端，AI 再向用户解释结果。

## 4. 当前提供的工具

### ping

检查 MCP 服务是否正常运行。

### import_trademark_excel

参数：

| 参数 | 含义 | 示例 |
|---|---|---|
| fileName | Excel 文件名 | trademarks.xlsx |
| contentBase64 | 文件二进制内容的标准 Base64 | UEsDB... |
| importType | 导入类型 | 中圆商标 |

只允许 xls、xlsx 文件。默认最大文件大小为 20 MB。

## 5. MCP 服务配置

配置文件：`src/main/resources/application.yaml`

当前使用 Streamable HTTP：

- 服务监听地址：`127.0.0.1:8081`
- MCP endpoint：`http://127.0.0.1:8081/mcp`
- 传输协议：`STREAMABLE`

本地启动：

```bash
./gradlew clean test
./gradlew bootRun
```

可在支持 Streamable HTTP 的 MCP 客户端中配置服务地址 `http://127.0.0.1:8081/mcp`。客户端具体配置格式因产品而异。

## 6. 仓库接口配置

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
```

字段说明：

- `base-url`：仓库后端基础地址。
- `batch-import-path`：批量导入接口路径。
- `file-field`：后端接收文件的 multipart 参数名，默认 file。
- `type-field`：后端接收导入类型的 multipart 参数名，默认 type；后端不需要类型字段时设置为空字符串。
- `max-file-size`：MCP 接受的最大文件大小。
- `connect-timeout` / `read-timeout`：连接和读取超时。

请对照后端 Controller 的实际定义核对 multipart 参数名。例如后端是 `@RequestParam("excelFile") MultipartFile file`，就应将 `file-field` 改成 `excelFile`。

## 7. 网络与 Docker 注意事项

`127.0.0.1` 永远指当前进程所在网络命名空间。

- MCP 和仓库后端都直接运行在宿主机：可以使用 127.0.0.1:30600。
- MCP 运行在 Docker，仓库后端运行在宿主机：通常需要使用 host.docker.internal（Linux 还需配置 host-gateway）。
- MCP 和仓库后端都在 Docker 网络：使用后端容器的服务名和容器端口，不要使用 127.0.0.1。
- 当前 MCP 服务绑定在 127.0.0.1，只允许本机连接。如需其他机器访问，需要调整监听地址，并在反向代理或网关上配置身份认证、访问控制和 HTTPS。

## 8. 安全与限制

- MCP 工具只应在用户明确要求导入时调用。
- 不要把 Base64 文件内容写入日志。
- 当前 HTTP MCP endpoint 默认没有内置身份认证。不要未经保护就暴露到公网或不可信网络；即使只监听 localhost，也应考虑浏览器跨源请求和 DNS rebinding 风险。
- 当前实现对文件扩展名、Base64、大小和 Excel 文件签名做基础校验；这不能替代后端的业务校验、恶意文件扫描和导入权限校验。
- Base64 会增加约三分之一的数据体积，且大文件可能受到 AI 客户端上下文、工具参数大小和传输实现的限制。生产环境的大文件场景建议升级为受控文件上传/临时文件引用方案，而不是让模型处理文件全文。
- 当前实现将后端响应原样作为文本返回，后续可根据实际响应 JSON 结构整理成功条数、失败条数和错误明细。

## 9. 正式联调前必须确认

1. 文件 multipart 字段名是否为 `file`。
2. 是否需要传入导入类型字段，字段名是否为 `type`，值是否接受“中圆商标”。
3. 接口是否还需要认证请求头、Cookie 或其他业务参数。
4. 后端响应 JSON 的成功标识、成功数量、失败数量和错误明细字段。
5. batchImport 是否同步完成，还是仅创建异步任务。

这些参数应以仓库后端 Controller 和实际接口契约为准，不能仅凭 MCP 侧推断。
