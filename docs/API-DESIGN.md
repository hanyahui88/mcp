# MCP SaaS API 设计

- 设计版本：V2.7
- 基线规格：docs/SPEC.md V2.7
- 外部 SaaS API：/api/v1
- MCP 协议端点：/mcp
- 状态：接口草案；实现阶段生成并测试最终 OpenAPI 契约

## 1. 设计原则

1. SaaS 管理 API 由 Next.js Route Handlers 提供。
2. Route Handler 只做身份/上下文接入、参数校验、应用服务调用和响应转换。
3. 租户 API 从已验证会话构造 TenantContext；不信任请求体或 URL 中 tenantId 作为授权依据。
4. 管理端与 Runtime 共用 Application Services。
5. MCP Server 使用独立私有内部 API，不直连数据库。
6. API Key、业务 Token、Provider Key 不在普通读取接口返回。
7. Tool 参数 Schema 与发布版本绑定；模型只能提交业务参数。
8. API 采用稳定错误码、requestId、幂等键和明确 HTTP 状态码。
9. 所有写操作执行服务端授权、运行时 Schema 校验和审计。
10. 对外 API 使用 HTTPS；内部 API 使用私有网络加 mTLS 或短期签名服务令牌。

## 2. 通用约定

### 2.1 基础路径

- SaaS 管理 API：/api/v1
- MCP Streamable HTTP：/mcp
- 内部 MCP API：/internal/v1/mcp
- 健康检查：各部署单元独立 /health
- 任务状态：/api/v1/tasks/{taskId}

### 2.2 请求头

| Header | 用途 |
|---|---|
| Authorization: Bearer | 用户会话/API Access Token（按身份平台设计） |
| X-Request-Id | 可选关联 ID，服务端校验后接受或重新生成 |
| Idempotency-Key | 创建任务、导入、写操作等需要幂等的请求 |
| Content-Type | application/json 或 multipart/form-data |

tenantId、userId、credentialId 不能通过自定义 Header 覆盖可信上下文。资源 ID 可用于定位资源，但服务端必须检查 tenant_id 和访问权限。

## 3. 统一响应

成功：

~~~json
{
  "code": 0,
  "message": "success",
  "data": {},
  "requestId": "..."
}
~~~

失败：

~~~json
{
  "code": "VALIDATION_FAILED",
  "message": "请求参数无效",
  "details": { "fields": ["name"] },
  "requestId": "..."
}
~~~

HTTP 状态码表达协议层状态；code 表达稳定业务错误。不得所有错误统一 HTTP 200。details 只包含可公开字段或安全摘要，不包含 SQL、堆栈、Token 或完整上游响应。

## 4. 外部 SaaS API

以下为建议契约。所有列表支持分页，所有租户接口按当前可信 TenantContext 隔离。

### 4.1 当前用户与租户

| Method | Path | 用途 |
|---|---|---|
| GET | /api/v1/me | 当前用户、平台身份和可用租户 |
| GET | /api/v1/tenants | 当前用户所属租户 |
| POST | /api/v1/tenants | 创建租户 |
| GET | /api/v1/tenants/{tenantId} | 租户详情 |
| PATCH | /api/v1/tenants/{tenantId} | 修改租户资料 |
| GET | /api/v1/tenants/{tenantId}/members | 成员列表 |
| POST | /api/v1/tenants/{tenantId}/invitations | 邀请成员 |
| POST | /api/v1/tenants/{tenantId}/invitations/{invitationId}/revoke | 撤销邀请 |
| PATCH | /api/v1/tenants/{tenantId}/members/{memberId} | 修改成员角色/状态 |
| DELETE | /api/v1/tenants/{tenantId}/members/{memberId} | 移除成员 |

URL 中 tenantId 仅用于资源定位，必须与当前成员权限匹配。

### 4.2 业务连接与凭证

| Method | Path | 用途 |
|---|---|---|
| GET | /api/v1/connections | 当前租户连接列表 |
| POST | /api/v1/connections | 创建连接 |
| GET | /api/v1/connections/{connectionId} | 连接详情 |
| PATCH | /api/v1/connections/{connectionId} | 修改连接配置 |
| POST | /api/v1/connections/{connectionId}/test | 测试连接 |
| POST | /api/v1/connections/{connectionId}/disable | 禁用连接 |
| POST | /api/v1/connections/{connectionId}/credentials | 添加业务凭证 |
| GET | /api/v1/connections/{connectionId}/credentials | 脱敏凭证列表 |
| POST | /api/v1/credentials/{credentialId}/validate | 验证凭证 |
| POST | /api/v1/credentials/{credentialId}/replace | 验证并替换凭证 |
| POST | /api/v1/credentials/{credentialId}/revoke | 撤销凭证 |
| DELETE | /api/v1/credentials/{credentialId} | 删除凭证元数据/密文 |

凭证写入只在创建/替换时接收一次明文，通过 TLS 进入受控加密流程；成功响应不回显 Token。普通 GET 只返回 scope、脱敏摘要、状态、到期时间和最近验证时间。

### 4.3 Provider 与 BYOK

| Method | Path | 用途 |
|---|---|---|
| GET | /api/v1/providers | 当前租户 Provider 配置 |
| POST | /api/v1/providers | 创建 Provider 配置 |
| PATCH | /api/v1/providers/{providerConfigId} | 修改模型、Base URL、默认和回退策略 |
| POST | /api/v1/providers/{providerConfigId}/credentials | 添加个人或租户共享 Key |
| GET | /api/v1/providers/{providerConfigId}/credentials | 脱敏凭证状态 |
| POST | /api/v1/provider-credentials/{credentialId}/validate | 验证 Key |
| POST | /api/v1/provider-credentials/{credentialId}/revoke | 撤销 Key |
| POST | /api/v1/providers/{providerConfigId}/test | 测试 Provider |

凭证 scope 由当前用户会话和服务端授权决定；普通成员不能将个人 Key 写成共享 Key。只有 Tenant Owner/Admin 的授权操作可以配置租户共享 Key 和共享回退策略。API 不提供读取密文或明文 Key 的接口。

解析规则：

- 个人 Key active → 使用个人 Key。
- 个人 Key 不存在 + 租户允许 fallback + 共享 Key active → 使用共享 Key。
- 个人 Key 存在但 expired/invalid/revoked/验证失败 → 不回退。
- 无可用凭证 → 返回 PROVIDER_CREDENTIAL_NOT_CONFIGURED 或 PROVIDER_CREDENTIAL_UNAVAILABLE。

### 4.4 Tools

| Method | Path | 用途 |
|---|---|---|
| GET | /api/v1/tools | 平台公共工具 + 当前租户工具 |
| POST | /api/v1/tools | 创建租户工具 Draft |
| GET | /api/v1/tools/{toolId} | 工具详情 |
| PATCH | /api/v1/tools/{toolId} | 修改 Draft |
| POST | /api/v1/tools/{toolId}/test | 受控测试执行 |
| POST | /api/v1/tools/{toolId}/publish | 发布指定版本 |
| POST | /api/v1/tools/{toolId}/disable | 禁用 |
| POST | /api/v1/tools/{toolId}/deprecate | 弃用 |
| GET | /api/v1/tools/{toolId}/versions | 版本历史 |
| POST | /api/v1/tools/{toolId}/rollback | 回滚指定版本 |

平台公共工具只能由 Platform Admin 管理；租户不能覆盖平台 namespace。工具定义、可发现性和实际业务授权分离。

### 4.5 OpenAPI 导入

| Method | Path | 用途 |
|---|---|---|
| POST | /api/v1/openapi-imports | 创建导入任务（URL 或上传文件引用） |
| GET | /api/v1/openapi-imports/{importId} | 查询导入状态 |
| GET | /api/v1/openapi-imports/{importId}/candidates | 获取候选 API |
| POST | /api/v1/openapi-imports/{importId}/selection | 保存选择和配置 |
| POST | /api/v1/openapi-imports/{importId}/drafts | 生成 Tool Draft |
| POST | /api/v1/openapi-imports/{importId}/cancel | 取消导入 |

URL 拉取经过 Connector SSRF 规则；远程 $ref 默认禁用或使用受控解析器。导入只生成 Draft，不自动发布。

### 4.6 Skills、MCP 客户端、审计和用量

| Method | Path | 用途 |
|---|---|---|
| GET/POST | /api/v1/skills | Skill 列表/创建 |
| GET/PATCH | /api/v1/skills/{skillId} | Skill 详情/编辑 |
| POST | /api/v1/skills/{skillId}/publish | 发布 Skill |
| POST | /api/v1/skills/{skillId}/disable | 禁用 Skill |
| GET | /api/v1/mcp-clients | MCP 客户端列表 |
| GET | /api/v1/oauth-authorizations | 授权记录 |
| POST | /api/v1/oauth-authorizations/{authorizationId}/revoke | 撤销授权 |
| GET | /api/v1/audit-logs | 审计查询 |
| GET | /api/v1/usage | 用量汇总 |
| GET | /api/v1/usage/tools | 工具调用统计 |
| GET | /api/v1/usage/models | 模型 Token 统计 |
| GET | /api/v1/usage/storage | 存储用量 |

MCP Client 的 Client ID、Redirect URI 和 Scope 变更必须校验权限；Secret 不得重复明文展示。

### 4.7 Tasks 与文件

| Method | Path | 用途 |
|---|---|---|
| POST | /api/v1/tasks | 创建异步任务 |
| GET | /api/v1/tasks | 当前租户任务列表 |
| GET | /api/v1/tasks/{taskId} | 任务状态和安全结果摘要 |
| POST | /api/v1/tasks/{taskId}/cancel | 取消任务 |
| POST | /api/v1/files | 上传文件或申请上传授权 |
| GET | /api/v1/files/{fileId} | 文件元信息 |
| POST | /api/v1/files/{fileId}/download-url | 获取短期预签名下载 URL |
| DELETE | /api/v1/files/{fileId} | 删除文件 |

文件 API 校验 tenant_id、配额、大小、类型和生命周期。大文件优先使用短期预签名 URL。

## 5. MCP 协议 API

MCP Streamable HTTP 端点保持 /mcp，协议方法由当前官方 MCP SDK 处理，不另造 REST Tool 协议。

- GET/POST/DELETE /mcp：按采用的 MCP SDK 和协议版本支持的方法处理。
- MCP Server 作为 OAuth Protected Resource 验证访问 Token。
- 资源元数据和授权服务器元数据按 MCP Authorization、RFC 9728/RFC 8414 实现。
- Tool List 只返回平台公共工具和当前授权租户可见的已发布工具。
- Tool Call 不接收 tenantId、userId、credentialId、providerCredentialId、Base URL 或 Authorization 等身份/凭证控制字段。
- MCP Server 不直接访问 PostgreSQL、Redis、KMS、S3 或业务 Token。
- 高风险操作必须走明确用户确认；不具备确认能力时拒绝执行。

## 6. MCP Server 私有内部 API

内部 API 只允许 MCP Server 服务身份访问，不暴露给浏览器或普通租户 Token。

建议接口：

| Method | Path | 用途 |
|---|---|---|
| POST | /internal/v1/mcp/tools/list | 获取授权范围内可发现工具 |
| POST | /internal/v1/mcp/tools/call | 执行工具 |
| POST | /internal/v1/mcp/authorization/introspect | 复核授权状态 |
| POST | /internal/v1/mcp/requests/{requestId}/cancel | 取消可取消的执行 |

### 6.1 内部服务身份

优先 mTLS；若部署环境不便，使用短期、限定 Audience 的服务签名令牌。声明包含 issuer/service identity、audience、issued-at、expiry、jti、requestId，并设置严格时钟偏差。防止重放，必要时对 jti 做短期去重。

MCP Server 可传递 OAuth Token 的验证结果或受控授权引用，但 Web 必须验证内部服务身份，并重新检查授权、租户成员和撤销状态。不能仅凭 MCP Server 提交的 tenantId/userId 信任上下文。

可信上下文使用签名声明或服务器端授权 ID 引用；Web 最终构造自己的 TenantContext。

### 6.2 工具调用契约

请求示例：

~~~json
{
  "requestId": "server-generated-uuid",
  "authorizationId": "opaque-authorization-reference",
  "toolName": "trademark.search",
  "arguments": { "keyword": "example" },
  "deadline": "2026-12-09T12:00:00Z"
}
~~~

requestId 由服务端生成或严格校验；authorizationId 是授权引用，不是模型自由指定的 credentialId；toolName 必须属于已发布 namespace；arguments 只包含 Tool Schema 允许的业务参数；deadline 由服务端限制。内部请求不传业务 Token、Provider Key 或 Base URL。

成功响应示例：

~~~json
{
  "requestId": "server-generated-uuid",
  "status": "succeeded",
  "content": [{ "type": "text", "text": "执行结果摘要" }]
}
~~~

错误响应携带稳定 errorCode、requestId 和安全 message；不返回密文、凭证明文或原始敏感响应。

## 7. 错误码与 HTTP 状态

| HTTP | 错误码示例 | 说明 |
|---|---|---|
| 400 | VALIDATION_FAILED | 参数或 Schema 不合法 |
| 401 | AUTHENTICATION_REQUIRED | 身份或 Token 无效 |
| 403 | AUTHORIZATION_DENIED | 平台权限/Scope 不允许 |
| 404 | RESOURCE_NOT_FOUND | 资源不存在或不可见 |
| 409 | IDEMPOTENCY_CONFLICT | 同幂等键不同请求 |
| 409 | RESOURCE_STATE_CONFLICT | 状态转换冲突 |
| 413 | PAYLOAD_TOO_LARGE | 文件/请求体超限 |
| 422 | CREDENTIAL_INVALID | 凭证验证失败 |
| 429 | RATE_LIMITED | 限流 |
| 502 | UPSTREAM_ERROR | 上游不可恢复错误 |
| 503 | UPSTREAM_UNAVAILABLE | 上游不可用/服务未配置 |
| 504 | UPSTREAM_TIMEOUT | 上游超时 |
| 500 | INTERNAL_ERROR | 未分类内部错误 |

补充稳定业务错误码：TENANT_CONTEXT_INVALID、TENANT_MEMBERSHIP_REQUIRED、CREDENTIAL_EXPIRED、CREDENTIAL_REVOKED、PROVIDER_CREDENTIAL_NOT_CONFIGURED、PROVIDER_CREDENTIAL_UNAVAILABLE、SSRF_BLOCKED、TOOL_DISABLED、CONFIRMATION_REQUIRED、TASK_NOT_CANCELLABLE、UPSTREAM_RESULT_UNKNOWN。

错误响应不能泄露 SQL、堆栈、内部路径、Token、API Key、Cookie 或敏感请求/响应正文。

## 8. 参数校验与安全

- Zod 用于 HTTP、内部 API、配置和任务边界运行时校验。
- Tool 输入 Schema 使用版本快照，发布后不可被草稿修改覆盖。
- 内部 API 契约版本化，未知字段默认拒绝。
- URL、Header、Method、Path、超时、响应大小由可信 Tool/Connection 配置限制。
- 资源 ID 不等于授权；所有读写删除都执行租户归属校验。
- OpenAPI URL 和远程引用执行 SSRF 防护。
- 上传使用文件大小、类型、签名、配额和生命周期校验。
- 写操作要求幂等策略；不对所有 POST 自动重试。
- 凭证、OAuth、Tool 发布和安全配置变更写审计。

## 9. API 兼容与演进

- 外部 API 使用 /api/v1。
- 内部 MCP API 使用独立版本前缀。
- 兼容性破坏通过新版本或弃用窗口处理。
- Tool Version 是模型调用契约的版本边界。
- OpenAPI 导入只生成 Draft，不自动发布。
- API 契约变化同步更新 OpenAPI、TypeScript Contracts、测试和相关技术文档。
