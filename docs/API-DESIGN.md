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

### 4.0 Web OIDC 登录与 Session

| Method | Path | 用途 | 成功/失败状态 |
|---|---|---|---|
| GET | /api/auth/login?returnTo=/ | 生成 state/nonce/PKCE S256，设置短期 HttpOnly transaction Cookie 并重定向到 OIDC Provider | 302；Provider 配置不可用时 302 到登录错误页 |
| GET | /api/auth/callback?code=...&state=... | 验证 transaction Cookie 和 state，交换授权码，验证 ID Token，按 issuer+subject 映射平台用户并创建 Session | 302；验证失败时 302 到通用认证失败页 |
| GET | /api/auth/session | 验证当前 Session Cookie 并返回当前平台用户摘要 | 200 / 401 / 503 |
| POST | /api/auth/logout | 撤销当前服务端 Session 并清除浏览器 Cookie | 200 / 503 |

Session Cookie：`mcp_session`，HttpOnly、SameSite=Lax、Path=/；生产环境 Secure。OIDC transaction Cookie：`mcp_oidc_transaction`，HttpOnly、SameSite=Lax、Path=/api/auth/callback、最长 10 分钟。Cookie 中不得存储业务 Token 或模型 Key。Session Cookie 为随机不透明凭证，数据库只存 SHA-256 哈希。

Callback 必须校验 state、nonce、Issuer、RS256 签名、Audience、azp 和时间声明；不能按 Email 自动创建关联或合并现有用户。ID Token 只用于建立平台身份，不得当作 SaaS API 或 MCP Access Token。登录错误响应不回显 Provider 错误详情、授权码或 Token。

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

#### 业务连接管理接口字段与行为（BE-04）

连接接口以服务端 `mcp_tenant_id` Cookie 选择当前租户；Cookie 仅是选择器，每次请求仍须通过 OIDC Session 和数据库成员关系重新授权。请求体禁止传入 `tenantId`、`userId`、凭证明文、Header、任意 Path 或 HTTP Method。

**创建：** `POST /api/v1/connections`

请求 JSON：
| 字段 | 类型 | 必填 | 约束 |
|---|---|---:|---|
| name | string | 是 | 去除首尾空白后 1–160 字符 |
| systemType | string | 是 | `rest` / `openapi` / `adapter` |
| environment | string | 是 | `production` / `staging` / `development` |
| baseUrl | string | 是 | HTTPS 绝对 URL；无 userinfo/query/fragment；默认仅 443；保存时执行 DNS 公网地址检查 |
| authType | string | 是 | `none` / `bearer` / `api_key` / `basic` / `oauth2` / `custom` |
| fallbackPolicy | string | 否 | 默认 `user_only`；或 `user_then_tenant_shared` |
| timeoutMs | integer | 否 | 默认 10000；250–60000 |

成功响应 `201`：连接对象包含 `id`、`name`、`systemType`、`environment`、`baseUrl`、`authType`、`fallbackPolicy`、`timeoutMs`、`status`、`configVersion`、`createdAt` 和 `updatedAt`，不包含任何凭证字段。

**读取：** `GET /api/v1/connections` 返回 `{ "items": [...] }`；`GET /api/v1/connections/{connectionId}` 返回 `{ "connection": {...} }`。租户 Owner/Admin/Member 可读取当前租户连接；跨租户 ID 返回 404。

**修改：** `PATCH /api/v1/connections/{connectionId}`。请求体包含至少一个可修改字段，并必须携带当前 `configVersion`（正整数）。成功响应返回新版本；版本已变化返回 `409 CONNECTION_VERSION_CONFLICT`。每次配置修改或启停都会递增版本。

**启停：** `POST /api/v1/connections/{connectionId}/enable` 与 `POST /api/v1/connections/{connectionId}/disable`。仅 Owner/Admin 可操作。禁用连接后连接测试被拒绝；启用后恢复可测试状态。

**连接测试：** `POST /api/v1/connections/{connectionId}/test`，仅 Owner/Admin 可调用。服务端使用保存的 Base URL 通过 SEC-01 Connector 发起无副作用 `HEAD /` 探测，不接受请求体中的 URL、Path、Method 或 Header。响应 `{ "result": { "connectionId", "reachable", "authenticationTested", "outcome", "statusCode", "durationMs" } }`。BE-04 只验证 DNS/TLS/HTTP 可达性，`authenticationTested` 固定为 false；凭证绑定与认证验证属于 BE-05。禁用连接返回 `409 CONNECTION_DISABLED`。

**权限矩阵：** Member 可列出/读取；Owner/Admin 可创建、修改、启停和测试。所有写入同时执行 TenantContext RLS 和 Repository tenant_id 条件。

**错误码：** `VALIDATION_FAILED`（400）、`AUTHENTICATION_REQUIRED`（401）、`AUTHORIZATION_DENIED`（403）、`CONNECTION_NOT_FOUND`（404）、`CONNECTION_DISABLED`（409）、`CONNECTION_VERSION_CONFLICT`（409）、`INVALID_URL` / `UNSAFE_PROTOCOL` / `UNSAFE_PORT` / `SSRF_BLOCKED`（400）、`TIMEOUT`（504）、`DNS_RESOLUTION_FAILED` / `UPSTREAM_ERROR`（502）、`RATE_LIMITED` / `CONCURRENCY_LIMIT`（429）。响应不包含完整 URL、DNS 地址、凭证、请求 Header 或上游正文。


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

平台公共工具只能由数据库 `platform_admins` 中处于 active 状态的 Platform Admin 管理；该授权清单仅由受控运维流程授予/撤销，应用角色不可自行写入。租户 Owner/Admin 可管理本租户工具，Member 只读发现。平台 namespace 在全平台保留，租户不得占用；同一工具仅允许一个有效发布版本。

Tool Version 是不可变快照：修改 Draft 追加新版本，不更新历史版本；发布追加发布记录，撤销只填入 revoked_at。回滚通过重新发布历史版本追加新的发布记录。禁用或弃用会撤销当前发布，使工具立即退出发现列表。Tool List 只返回当前租户与平台范围内 status=published 且存在未撤销发布记录的工具；可发现不代表执行授权，调用时仍由 BE-07 重新授权。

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
| 413 | REQUEST_TOO_LARGE / RESPONSE_TOO_LARGE | Connector 请求体或上游响应体超过配置上限 |
| 422 | CREDENTIAL_INVALID | 凭证验证失败 |
| 429 | RATE_LIMITED | 限流 |
| 429 | CONCURRENCY_LIMIT | Connector 并发或等待队列已满 |
| 502 | UPSTREAM_ERROR | 上游不可恢复错误 |
| 503 | UPSTREAM_UNAVAILABLE | 上游不可用/服务未配置 |
| 504 | UPSTREAM_TIMEOUT / TIMEOUT | 上游请求或 DNS 解析超时 |
| 500 | INTERNAL_ERROR | 未分类内部错误 |

补充稳定业务错误码：TENANT_CONTEXT_INVALID、TENANT_MEMBERSHIP_REQUIRED、CREDENTIAL_EXPIRED、CREDENTIAL_REVOKED、PROVIDER_CREDENTIAL_NOT_CONFIGURED、PROVIDER_CREDENTIAL_UNAVAILABLE、SSRF_BLOCKED、UNSAFE_PROTOCOL、UNSAFE_PORT、DNS_RESOLUTION_FAILED、HEADER_BLOCKED、REDIRECT_BLOCKED、TOOL_DISABLED、CONFIRMATION_REQUIRED、TASK_NOT_CANCELLABLE、UPSTREAM_RESULT_UNKNOWN。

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


## 10. API 具体入参与出参契约（强制要求）

当前接口清单用于说明资源范围和路由规划，**不能单独作为开发/联调依据**。每一个准备进入开发的接口，都必须补齐可执行的请求/响应契约；不得只写 Method、Path 和用途。

每个接口至少定义：

| 项目 | 必须明确的内容 |
|---|---|
| 接口标识 | 唯一 operationId、名称、用途 |
| 请求 | HTTP Method、完整 Path、Content-Type |
| 认证 | 是否需要登录、Token 类型、服务身份要求 |
| 授权 | 所需平台角色、租户角色、OAuth Scope |
| Path 参数 | 名称、类型、格式、是否必填、校验规则 |
| Query 参数 | 名称、类型、默认值、边界、排序/分页规则 |
| Header | 必需/可选 Header、幂等要求 |
| Request Body | 完整 JSON Schema、字段类型、必填/可空、长度/范围/枚举、示例 |
| Response | HTTP 状态码、完整成功 JSON、字段含义和可空性 |
| Error | 可能的 HTTP 状态码、稳定 error code、触发条件 |
| 行为约束 | 事务、幂等、并发、审计、异步状态和副作用 |
| 安全约束 | 租户归属校验、敏感字段处理、是否允许重复提交 |

接口契约以 OpenAPI 3.x 为机器可读事实来源；TypeScript Contracts/Zod Schema 从同一契约或同一源模型生成/校验，避免手工维护多套不一致定义。实现、测试和文档必须一致。

### 10.1 分页与列表契约

列表接口统一使用以下 Query 约定（具体资源可声明不支持的参数）：

| 参数 | 类型 | 必填 | 规则 |
|---|---|---|---|
| page | integer | 否 | 默认 1，最小 1 |
| pageSize | integer | 否 | 默认 20，范围 1–100 |
| sort | string | 否 | 仅允许接口声明的字段 |
| order | string | 否 | asc / desc，默认 desc |

分页响应：

~~~json
{
  "code": 0,
  "message": "success",
  "data": {
    "items": [],
    "pagination": {
      "page": 1,
      "pageSize": 20,
      "total": 0,
      "hasNext": false
    }
  },
  "requestId": "req_01J..."
}
~~~

高频或大数据量列表可采用 cursor 分页，但必须在接口定义中明确 cursor 的不透明性、有效期和排序稳定性，不得同时混用 page 与 cursor。

### 10.2 创建业务连接

**POST /api/v1/connections**

- 认证：OIDC 登录会话。
- 授权：当前租户 Tenant Owner/Admin；若产品策略允许成员创建连接，必须在此处明确。
- Header：Content-Type: application/json；X-Request-Id 可选。
- TenantContext：从已验证会话构建；请求体不得包含 tenantId。
- 幂等：创建操作建议支持 Idempotency-Key。

请求：

~~~json
{
  "name": "生产 ERP",
  "systemType": "rest",
  "environment": "production",
  "baseUrl": "https://erp.example.com/api",
  "authType": "bearer",
  "fallbackPolicy": "user_then_tenant_shared",
  "timeoutMs": 10000
}
~~~

字段规则：
- name：string，必填，1–160 字符。
- systemType：rest / openapi / adapter，必填。
- environment：production / staging / development，必填。
- baseUrl：合法 HTTPS URL，必填；保存时执行 SSRF 校验，执行请求时再次校验。
- authType：none / bearer / api_key / basic / custom（最终枚举以 Adapter 能力为准）。
- fallbackPolicy：user_only / user_then_tenant_shared，必填；共享回退必须经租户管理员明确配置。
- timeoutMs：integer，1000–60000，默认 10000。

成功响应（201）：

~~~json
{
  "code": 0,
  "message": "success",
  "data": {
    "id": "0193c8a0-7b12-7a31-9d21-7d3e6d3e2c10",
    "name": "生产 ERP",
    "systemType": "rest",
    "environment": "production",
    "baseUrl": "https://erp.example.com/api",
    "authType": "bearer",
    "fallbackPolicy": "user_then_tenant_shared",
    "timeoutMs": 10000,
    "status": "active",
    "createdAt": "2026-12-10T02:00:00Z"
  },
  "requestId": "req_01J..."
}
~~~

错误：400 VALIDATION_FAILED；401 AUTHENTICATION_REQUIRED；403 AUTHORIZATION_DENIED；409 RESOURCE_STATE_CONFLICT；422 SSRF_BLOCKED。

### 10.3 添加业务凭证

**POST /api/v1/connections/{connectionId}/credentials**

- 认证：OIDC 登录会话。
- 授权：个人凭证仅允许当前用户写入 personal scope；tenant_shared 仅 Tenant Owner/Admin 可写。
- Path：connectionId，UUID，必填；必须属于当前可信租户。
- Header：Content-Type: application/json；建议 Idempotency-Key。
- 明文 Token 仅在本次创建请求中传输；服务端验证并加密保存，响应永不回显。

请求：

~~~json
{
  "scope": "personal",
  "token": "一次性提交的业务系统 Token",
  "expiresAt": "2027-01-10T00:00:00Z"
}
~~~

字段规则：
- scope：personal / tenant_shared，必填；服务端还要校验操作者权限。
- token：string，必填，长度按目标系统限制；不得记录日志、审计正文或错误信息。
- expiresAt：RFC 3339 时间，可选；必须晚于当前时间。

成功响应（201）：

~~~json
{
  "code": 0,
  "message": "success",
  "data": {
    "credentialId": "0193c8a0-7b12-7a31-9d21-7d3e6d3e2c11",
    "scope": "personal",
    "maskedValue": "****9f3a",
    "status": "pending_validation",
    "expiresAt": "2027-01-10T00:00:00Z",
    "createdAt": "2026-12-10T02:01:00Z"
  },
  "requestId": "req_01J..."
}
~~~

错误：400 VALIDATION_FAILED；401 AUTHENTICATION_REQUIRED；403 AUTHORIZATION_DENIED；404 RESOURCE_NOT_FOUND；422 CREDENTIAL_INVALID。凭证失效、过期、撤销或验证失败时，不允许静默回退到租户共享凭证。

### 10.4 创建异步任务

**POST /api/v1/tasks**

- 认证：OIDC 登录会话或经授权的服务身份（按任务类型限制）。
- 授权：当前租户角色和任务类型策略。
- Header：Idempotency-Key 必填；Content-Type: application/json。
- tenantId、createdBy 不允许由请求体指定；从可信上下文写入。

请求：

~~~json
{
  "taskType": "openapi_import",
  "payload": {
    "connectionId": "0193c8a0-7b12-7a31-9d21-7d3e6d3e2c12",
    "sourceType": "url",
    "sourceUrl": "https://api.example.com/openapi.json"
  }
}
~~~

字段规则：
- taskType：string，必填，只允许服务端注册的任务类型。
- payload：object，必填；由 taskType 对应的 Zod Schema 严格校验。
- connectionId：UUID，必须属于当前租户。
- sourceUrl：HTTPS URL；Worker 拉取前必须重新执行 SSRF/DNS/重定向校验。
- payload 不得包含业务 Token、Provider Key、tenantId 或任意凭证标识。

成功响应（202）：

~~~json
{
  "code": 0,
  "message": "accepted",
  "data": {
    "taskId": "0193c8a0-7b12-7a31-9d21-7d3e6d3e2c13",
    "taskType": "openapi_import",
    "status": "queued",
    "createdAt": "2026-12-10T02:02:00Z",
    "statusUrl": "/api/v1/tasks/0193c8a0-7b12-7a31-9d21-7d3e6d3e2c13"
  },
  "requestId": "req_01J..."
}
~~~

错误：400 VALIDATION_FAILED；401 AUTHENTICATION_REQUIRED；403 AUTHORIZATION_DENIED；409 IDEMPOTENCY_CONFLICT；413 PAYLOAD_TOO_LARGE。

### 10.5 查询任务状态

**GET /api/v1/tasks/{taskId}**

- Path：taskId，UUID，必填。
- Query：无。
- 认证/授权：当前租户成员；资源必须属于当前 tenant_id。
- 请求 Body：无。

成功响应（200）：

~~~json
{
  "code": 0,
  "message": "success",
  "data": {
    "taskId": "0193c8a0-7b12-7a31-9d21-7d3e6d3e2c13",
    "taskType": "openapi_import",
    "status": "running",
    "progress": {
      "current": 3,
      "total": 10,
      "unit": "operations"
    },
    "result": null,
    "error": null,
    "createdAt": "2026-12-10T02:02:00Z",
    "startedAt": "2026-12-10T02:02:03Z",
    "completedAt": null
  },
  "requestId": "req_01J..."
}
~~~

result 仅在 succeeded 后返回安全结果引用或摘要；error 仅返回稳定 errorCode 和脱敏 message，不返回堆栈、原始响应或凭证内容。无权访问与资源不存在可统一返回 404，避免资源枚举。

### 10.6 统一错误响应示例

HTTP 422：

~~~json
{
  "code": "VALIDATION_FAILED",
  "message": "请求参数无效",
  "details": {
    "fields": [
      {
        "field": "timeoutMs",
        "reason": "必须在 1000 到 60000 之间"
      }
    ]
  },
  "requestId": "req_01J..."
}
~~~

错误 details 只能包含字段名、规则和安全提示；不得包含输入中的 Token、API Key、Cookie 或完整敏感数据。

### 10.7 接口交付门禁

接口进入实现前，必须具备：
1. OpenAPI 3.x operation 定义和请求/响应 Schema。
2. Zod 运行时校验 Schema 或可验证的生成流程。
3. TypeScript Request/Response 类型。
4. 成功、参数错误、认证失败、权限失败和资源不存在测试。
5. 幂等、租户隔离、敏感字段不回显测试（适用时）。
6. 与本文示例和错误码一致的契约测试。

本文中的 UUID、时间和域名均为示例值，不代表真实资源。示例契约在实现前仍需与具体业务规则评审确认。


### 10.8 租户、成员、角色与邀请（BE-03）

所有接口使用 OIDC Web Session Cookie `mcp_session` 认证。租户 ID 只用于资源定位；服务端必须从 Session 得到 userId，再通过 DB-03 的用户级 RLS 查询当前 active 成员关系。请求体禁止传入 userId、tenantId、role（除明确的成员角色操作外）或 TenantContext。成功/错误响应均设置 `Cache-Control: no-store`。

**GET /api/v1/tenants**：无 Body/Query。返回当前用户的 active 租户：

~~~json
{ "items": [{ "tenantId": "uuid", "tenantName": "Acme", "tenantSlug": "acme", "tenantStatus": "active", "userId": "uuid", "role": "owner", "membershipStatus": "active" }] }
~~~

**POST /api/v1/tenants**：仅允许 `name`（string，1–160 字符）和 `slug`（string，规范化小写，匹配 `[a-z0-9][a-z0-9-]{1,78}[a-z0-9]`；最短 3 字符）两个字段。服务端生成 UUID，并在同一数据库事务中创建 Tenant 与首位 active Owner。成功 201：

~~~json
{ "tenant": { "id": "uuid", "name": "Acme", "slug": "acme", "status": "active" } }
~~~

**GET /api/v1/tenant-context**：无 Body。读取 `mcp_tenant_id` Cookie 并重新验证当前 Session 与 active membership；返回 `{ tenantId, role, expiresAt }`，不向浏览器暴露完整内部 TenantContext。未选择租户返回 404 `TENANT_NOT_SELECTED`。

**POST /api/v1/tenants/{tenantId}/switch**：无 Body。必须重新查询当前用户的 active membership 和 active tenant；成功 200 并设置 HttpOnly、SameSite=Lax、生产环境 Secure 的 `mcp_tenant_id` Cookie。该 Cookie 仅是 UI 选择状态，不是授权凭证；后续请求仍必须重验成员关系。

**GET /api/v1/tenants/{tenantId}/members**：Owner/Admin/Member 均可读取当前租户 active 成员；返回 `memberId,userId,displayName,role,status,joinedAt,createdAt`。

**PATCH /api/v1/tenants/{tenantId}/members/{memberId}**：仅 Owner。Body 严格只允许 `{ "role": "owner" | "admin" | "member" }`。Owner 转让在一个事务内锁定 Tenant 行，原 Owner 降为 Admin，目标 active 成员升为 Owner；禁止自我转让和并发产生多个不一致的转让结果。成功返回更新后的成员摘要。

**DELETE /api/v1/tenants/{tenantId}/members/{memberId}**：Owner 可移除任意非最后 Owner 成员；Admin 仅可移除其他 Member；Member 不可移除成员。移除采用状态更新 `removed`，不物理删除。最后一个 active Owner 受数据库事务行锁保护，返回 409 `LAST_OWNER_PROTECTED`。

**POST /api/v1/tenants/{tenantId}/invitations**：Owner 可邀请 Admin/Member；Admin 只能邀请 Member。Body 严格为 `{ "email": "user@example.com", "role": "admin" | "member" }`。邀请有效期 7 天；返回的随机 Token 只展示一次，数据库只保存 SHA-256 哈希。成功 201：

~~~json
{ "invitation": { "id": "uuid", "role": "member", "expiresAt": "2027-01-01T00:00:00.000Z", "token": "one-time-random-token" } }
~~~

**POST /api/v1/tenants/{tenantId}/invitations/{invitationId}/revoke**：Owner/Admin 可撤销未接受邀请；成功 200。**POST /api/v1/invitations/accept**：当前登录用户必须具有 OIDC 已验证邮箱快照，Body 严格为 `{ "token": "..." }`；服务端按 Token 哈希精确定位邀请，校验邮箱、有效期、未撤销/未接受状态，再在租户事务内原子消费邀请并创建/恢复成员关系。Token 不得写日志。

错误状态：401 `AUTHENTICATION_REQUIRED`；403 `TENANT_MEMBERSHIP_REQUIRED` / `AUTHORIZATION_DENIED` / `VERIFIED_EMAIL_REQUIRED`；404 `TENANT_MEMBER_NOT_FOUND` / `TENANT_INVITATION_INVALID`；409 `TENANT_SLUG_TAKEN` / `TENANT_INVITATION_PENDING` / `ALREADY_TENANT_MEMBER` / `LAST_OWNER_PROTECTED` / `OWNER_TRANSFER_REQUIRED` / `ALREADY_OWNER`。不得把数据库错误、SQL 或 Token 写入响应。

## BE-07 工具执行 API

**POST /api/v1/tools/execute**：当前租户成员通过 HttpOnly Session Cookie 调用。租户从 `mcp_tenant_id` 选择 Cookie 读取，但必须由服务端重新校验成员关系；不接受 Body 中的 tenantId/userId/role。Body 与 `ToolExecutionCommandSchema` 严格一致：

~~~json
{
  "toolName": "crm.lookup_customer",
  "arguments": { "customerId": "C-10001" },
  "idempotencyKey": "optional-client-generated-key",
  "confirmationToken": "optional-one-time-server-issued-token"
}
~~~

工具名必须为 `namespace.externalName`。参数按当前 active publication 对应的不可变 JSON Schema 校验。连接、Base URL、HTTP Method、Path、认证 Header、超时和响应限制均由已发布版本及当前租户连接配置确定，模型不得覆盖。

成功 200 返回 `{ "output": ... }`；上游错误返回 `{ "output": { "code": "...", "status": 401 }, "isError": true }`。服务错误返回 `{ "error": "STABLE_ERROR_CODE", "requestId": "..." }`。主要错误：`TOOL_NOT_FOUND_OR_NOT_PUBLISHED`、`TOOL_ARGUMENTS_INVALID`、`CONNECTION_DISABLED_OR_NOT_FOUND`、`CREDENTIAL_NOT_CONFIGURED`、`TOOL_CONFIRMATION_REQUIRED`、`IDEMPOTENCY_IN_PROGRESS`、`CONNECTOR_SECURITY_BLOCKED`、`UPSTREAM_TIMEOUT`。所有响应 `Cache-Control: no-store`；不得返回凭证、认证 Header 或原始上游错误正文。


**POST /api/v1/tools/confirmations**：申请高风险工具确认挑战。请求仅包含 `toolName` 和按当前发布 Schema 校验的 `arguments`，不接受 `confirmed`、Token 或身份字段。响应返回 `challengeId`、待执行工具名、参数展示值和五分钟过期时间；此请求不授权执行，也不签发 Token。

**POST /api/v1/tools/confirmations/{challengeId}/approve**：用户在确认界面核对工具和参数后，通过独立同源 POST 明确批准。服务端重新校验 Session、租户成员、挑战所有者、过期时间及当前 active publication/版本；批准成功才返回一次性 `confirmationToken`。Token 使用随机不透明值，数据库只保存 SHA-256 摘要，并通过部分唯一索引禁止摘要重复；客户端应立即将其用于对应的工具执行请求，不得写入持久化日志。

执行服务消费 Token 时核对 tenant/user/tool/version/argumentsHash，并在 PostgreSQL 行锁事务内原子迁移 `issued → consumed`。重复消费、并发重放、参数或版本变化、跨租户/用户使用及过期均拒绝。挑战表启用并强制 RLS。

当前 `POST /api/v1/tools/execute` 仍为 Web Session 入口。MCP Server 使用独立的 HMAC 内部网关完成 OAuth principal 到 TenantContext 的映射；不得把 OAuth Bearer Token 转发给 Web。

**POST /api/internal/mcp/resolve-context**：仅供 MCP Server 调用的内部身份解析接口，不是公网用户 API。请求必须包含 `x-mcp-internal-timestamp`（Unix 秒）、`x-mcp-internal-nonce`（随机 Base64URL）和 `x-mcp-internal-signature`（HMAC-SHA256 Hex）。签名原文为 `timestamp + "\\n" + nonce + "\\nPOST\\n/api/internal/mcp/resolve-context\\nSHA256(rawBody)`；时间偏差最多 60 秒，Nonce 通过 PostgreSQL 唯一摘要原子消费并启用强制 RLS，重复请求拒绝。

请求 JSON 字段：`issuer`、`subject`、`clientId`、`tokenId`（JWT jti）、`audience[]`、`scopes[]`、`expiresAt`（Unix 秒）、`requiredScopes[]`。不接受 `tenantId` 或 `userId`。Web 重新检查配置的 Issuer/Resource、已有 issuer+subject 用户映射、授权记录中的 jti SHA-256、Client ID、授权撤销/到期、授权 Scope、Client 状态，并重新查询当前租户成员关系和租户状态。租户 ID 只能从有效 OAuth 授权记录读取。

成功响应返回最小化 `context`（tenantId、userId、issuer、platformSubject、scopes、requestId、expiresAt）及成员角色；所有响应 `Cache-Control: no-store`。失败返回稳定错误码，绝不回显 Token、签名或数据库细节。HMAC Secret 必须至少 32 字节；生产内部 URL 必须 HTTPS。

### 4.7 MCP 内部 SaaS Tool Action（私有接口）

POST /api/internal/mcp/tool-action：仅供 MCP Server 调用，不是浏览器或外部 MCP Client API。Header 与 resolve-context 一致：x-mcp-internal-timestamp、x-mcp-internal-nonce、x-mcp-internal-signature。HMAC-SHA256 签名覆盖 timestamp、nonce、HTTP method、固定 Path 和原始 Body SHA-256；时钟窗口 60 秒，Nonce 通过 PostgreSQL 唯一摘要原子消费并强制 RLS。请求不得携带原始 OAuth Bearer Token。

请求公共字段 context：tenantId、userId、issuer、platformSubject、clientId、authorizationId、scopes[]、requestId、expiresAt（Unix 毫秒）。这些字段只能来自 MCP OAuth Gateway 的 Web 响应并由 MCP 内部 HMAC 保护；Web 仍重新验证授权记录和租户成员，不能只信任上下文快照。

Action 请求：

- 执行：{ "context": {...}, "action": "execute", "command": { "toolName": "crm.lookup_customer", "arguments": {}, "idempotencyKey": "optional", "confirmationToken": "optional-one-time-token" } }
- 申请确认：{ "context": {...}, "action": "request_confirmation", "command": { "toolName": "crm.update_customer", "arguments": {} } }
- 批准确认：{ "context": {...}, "action": "approve_confirmation", "challengeId": "uuid" }

成功响应分别为统一 ToolExecutionResult、确认挑战（challengeId/toolName/参数/expiry）或一次性 confirmationToken。所有响应 Cache-Control: no-store。错误状态包含 400 参数无效、401 内部签名/Nonce/上下文无效、403 OAuth 授权或成员失效、409/501 执行策略错误、502/503 上游或凭证基础设施失败。错误响应只返回稳定错误码，不返回签名、Token、凭证或上游正文。

MCP Server 注册 saas_tool_execute、saas_tool_request_confirmation、saas_tool_approve_confirmation 三个协议工具。所有 Handler 从请求级 AsyncLocalStorage 读取可信 TenantContext；模型只能提供工具名和业务参数。高风险 Token 通过内部签名请求传输，由 Web ToolExecutionService 原子消费；不能由 MCP 侧自行校验或消费。


### 4.8 异步工具任务 API（PostgreSQL Task + Outbox）

**POST /api/v1/tasks/tool-execution**：通过当前 Web Session 和 `mcp_tenant_id` 选择租户。Body 与 `ToolExecutionCommandSchema` 一致，但必须提供 `idempotencyKey`；禁止提供 `confirmationToken`。服务端读取当前有效发布版本并再次校验业务参数。高风险或要求人工确认的工具拒绝进入持久化队列（409 `ASYNC_HIGH_RISK_CONFIRMATION_UNSUPPORTED`），必须使用在线确认执行链路。

服务端在单个 TenantContext PostgreSQL 事务中写入 tasks、idempotency_records 和 outbox_events。任务仅保存已校验参数和最小化服务端身份上下文；不保存 Bearer Token、凭证或一次性确认 Token。相同幂等键和参数重放返回原 taskId，不同参数返回 409 `IDEMPOTENCY_KEY_CONFLICT`。Outbox payload 仅包含 taskId。

新任务返回 202；幂等重放返回 200，并返回当前任务状态。Outbox Relay 使用独立 `OUTBOX_DATABASE_URL` 数据库角色，角色仅授予 `outbox_events` SELECT/UPDATE 并具备跨租户扫描能力；不得复用 Web/Worker 业务数据库账号。Redis 仅承载 taskId/tenantId，不承载业务参数、凭证或 TenantContext。

**GET /api/v1/tasks/{taskId}**：只有当前租户中任务创建者可读取状态、脱敏输出和稳定错误码；不返回内部上下文快照或原始执行输入。

**POST /api/v1/tasks/{taskId}/cancel**：只有任务创建者可取消 queued/running 任务。PostgreSQL `tasks.status` 是权威状态；Worker 通过短间隔轮询发现取消并将 AbortSignal 传给 Connector。取消是 best-effort：上游已经完成的副作用无法撤回。

Worker 消费时先在租户 RLS 事务中将 queued 原子切换为 running 并创建 task_attempt；完成后更新 tasks/task_attempts。重复 Outbox 投递使用稳定 BullMQ jobId，重复 Worker 消费由 PostgreSQL 状态转换拒绝。Outbox processing 事件使用 available_at 租约，崩溃后可重新投递。
