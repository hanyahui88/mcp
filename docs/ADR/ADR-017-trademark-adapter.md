# ADR-017：SaaS 商标仓库 Adapter 与文件访问边界

> 决策编号：ADR-017
>
> 创建日期：2026-12-14
>
> 决策状态：已接受
>
> 关联任务：EXT-01

## 1. 背景

独立 MCP Server 原有 `warehouse-client` 直接读取本机临时文件，并从本地 TokenStorage 取得商标仓库 Token。该路径不能用于多租户 SaaS：SaaS MCP Server 不拥有租户文件、业务凭证或业务身份，也不能绕过统一 ToolExecutionService。

## 2. 决策

1. 保留 `apps/mcp-server/src/warehouse-client.ts`、本地 FileStorage 和 `import_trademark_excel` 作为独立本地兼容模式，不将其接入 SaaS。
2. 新建 `adapters/trademark`，通过 `@mcp/core` 的 Connector Port 发起商标仓库 Multipart 请求；Base URL 来自 Business Connection，认证 Header 只能来自 Credential Resolver。
3. SaaS 通过 Tool Registry 发布 `trademark.import_excel`。执行配置必须显式声明 `adapter: trademark_import`，且绑定租户 Business Connection。该工具为高风险写操作，必须使用服务端一次性确认记录。Adapter 会发送由租户、Connection、不可变 Tool Version、路径、fileId 和 importType 派生的确定性 `Idempotency-Key`；在真实仓库确认会遵守该 Header 前，Tool 仍保持 `idempotencyPolicy.enabled: false`，不向 MCP 客户端宣称可安全重试。
4. `fileId` 和 `importType` 是唯一模型输入。商标仓库 `agencyId`、`upstreamUserId`、请求路径和 multipart 字段名均来自已发布 Tool Version 的可信配置，不允许模型覆盖。
5. SaaS 文件通过 Web FileService 的内部执行入口读取：重新校验当前租户成员状态、文件所有权、文件状态、Provider、大小和 SHA-256，然后由 ObjectStorage Port 读取对象。文件正文只在 Web 服务端和商标 Adapter 的调用生命周期内存在，不通过签名 URL 回流、不放入 MCP 参数/模型上下文/审计日志。
6. 商标 Adapter 使用受限 Multipart 编码，经专用 SecureHttpConnector 调用上游；写请求不自动重试或跟随重定向。请求大小上限 10 MiB，单文件限制 9,000,000 字节；专用 Connector 限制并发 2、队列 10、每租户 10 次/分钟，超时上限 60 秒。
7. 上游 401/403/408/429/5xx 映射为稳定错误码，不回传上游错误正文；成功响应在返回前进行结构化脱敏和长度限制。
8. 业务系统继续负责最终角色和数据权限。SaaS 不复制商标仓库的角色模型，也不将平台 Tenant Member 角色映射成上游授权。

## 3. 配置契约

租户 Tool Version 的 `executionConfig` 采用以下受限字段：

- `adapter: "trademark_import"`
- `method: "POST"`
- `path`：Connection Base URL 下的相对路径
- `agencyId`、`upstreamUserId`：租户管理员配置的外部业务身份映射
- 可选 `agencyName`、`fileField`、`typeField`
- 可选 `timeoutMs`

Tool 输入 Schema 仅声明 `fileId`（UUID）与 `importType`（1–100 字符）。`agencyId` 和 `upstreamUserId` 当前是租户级静态外部身份映射，不实现 SaaS Member 到商标仓库用户的自动映射；Connection 必须使用 `fallbackPolicy: user_then_tenant_shared`，Credential 必须使用 `tenant_shared` scope 并与该外部用户身份匹配；当前若解析到 `personal` scope，Adapter 会 fail-closed。若上游要求逐成员授权，需另行设计可信身份映射后再启用，不得用平台 Member ID 或角色猜测上游身份。不得在 Tool 配置、Skill 或参数中保存 Token、Cookie、Authorization 或 API Key。

Connection 使用 `custom` 认证时，凭证内容可为 `{"token":"..." }`；`token` 仅作为 Credential Resolver 生成的可信认证 Header，Connector 仍执行 URL/DNS/SSRF、Header、请求大小、超时、限流和并发校验。

## 4. 影响与边界

- 复用现有 `stored_files`、FileService、ObjectStorage Port；不增加文件表、上传协议、生命周期管理或分段上传。
- SaaS 商标 Adapter 限制 9 MB 文件，以满足 Connector 10 MiB 请求上限；更大文件需要后续独立评估，不扩展 OBJ-01。
- 商标 Adapter 的内部文件读取执行所有者可见性检查：Member 仅能读取本人文件，Owner/Admin 可读取租户内文件。通用文件元数据 GET/下载 URL 保持既有租户内行为，不扩展 OBJ-01。
- 本地旧客户端默认超时为 600 秒；SaaS 必须遵守 SEC-01 Connector 的 60 秒单请求上限。若目标仓库常规导入超过 60 秒，应后续设计异步导入/状态查询契约，不得绕过 Connector 放宽限制。超时意味着上游可能已经处理请求；即使已发送 `Idempotency-Key`，在确认目标仓库实际支持前也不得假设已去重，不得自动重放，用户应先核对上游结果再决定是否重试。
- 真实商标仓库凭证和业务身份映射由部署/租户管理员配置；CI Mock 不等于真实业务 E2E。

## 5. 验证

- Adapter Multipart 字段、文件字节和可信身份映射合约测试。
- 上游认证/授权/超时/拒绝/不可用错误映射测试。
- Tool Registry 配置约束、非商标工具 REST 委托和缺少凭证 fail-closed 测试。
- 文件租户归属、完整性、Provider 和大小检查。
- CI 通过后仍需使用真实商标仓库测试租户完成端到端验证。
