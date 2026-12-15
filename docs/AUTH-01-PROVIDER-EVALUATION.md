# AUTH-01：身份平台与 MCP OAuth 能力评估

- 评估日期：2026-12-10
- 基线：`docs/SPEC.md` V2.7、`docs/TECHNICAL-DESIGN.md` V2.7
- MCP 协议参考：2026-07-28 Authorization / Client Registration
- 状态：Auth0 测试租户与 MCP API 基础配置已由用户确认；资源服务器自动化测试通过 CI；标准 MCP SDK Client 正向真实 OAuth 联调已通过；真实 Token 负向测试按用户指示暂时暂停；Claude Code、Claude Desktop、ChatGPT 逐客户端兼容性仍待验证
- 结论边界：本文件是供应商能力初筛，不代表任何供应商已通过本项目真实联调。

## 1. 重要协议更新

当前 MCP 规范已将 Client ID Metadata Documents（CIMD）作为无预先关系客户端的优先注册机制。2026-07-28 版本将 Dynamic Client Registration（DCR）标记为 Deprecated，仅保留向后兼容用途。客户端注册优先级为：

1. 已预注册客户端凭证；
2. Authorization Server Metadata 声明支持时使用 CIMD；
3. 旧客户端兼容场景再回退 DCR；
4. 最后由用户手工输入客户端信息。

因此，原计划中把 DCR 作为 MCP 客户端默认动态注册方式的描述已经过时。本项目应以 CIMD + 预注册为主，DCR 仅作兼容能力，不应为了 DCR 而启用无保护的开放注册。

当前 MCP 授权还要求 Resource Indicator（RFC 8707）：客户端在授权请求和 Token 请求中传递 `resource`，其值标识目标 MCP Server；MCP Server 必须校验 Access Token 是为自身资源签发的。不能只验证签名、Issuer 和过期时间，还必须校验 Audience/资源绑定。

MCP Server 自身需要发布 Protected Resource Metadata（RFC 9728）；Authorization Server 需要发布 OAuth Authorization Server Metadata（RFC 8414）或符合要求的 OIDC Discovery 文档。ID Token 不能作为 MCP API Access Token。

参考：
- MCP 2026-07-28 Client Registration：<https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/authorization/client-registration.mdx>
- MCP 2026-07-28 Authorization：<https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization>
- Keycloak 对当前 MCP 规范的能力说明：<https://www.keycloak.org/securing-apps/mcp-authz-server>

## 2. 供应商能力初筛

| 能力 | Keycloak | Auth0 | ZITADEL | Logto |
|---|---|---|---|---|
| OIDC Provider / Discovery | 已公开支持 | 已公开支持，待 PoC 核实租户配置 | 已公开支持 | 已公开支持 |
| Authorization Code + PKCE | 已公开支持 | 已公开支持 | 已公开支持 | 已公开支持 |
| Token Introspection | 已公开支持 | 有对应能力，需按具体 API/Token 类型 PoC | 已公开支持 | 已公开支持 |
| Token Revocation | 已公开支持 | 有对应能力，需按具体配置 PoC | 已公开支持 | 已公开支持 |
| Refresh Token Rotation | 支持配置，需实测轮换/重用检测 | 已公开支持，需按应用策略配置 | 已公开支持 | 需按应用配置验证 |
| CIMD（当前 MCP 首选） | 实验性支持；当前 MCP 整体合规状态标为 Experimental | 2026-11 官方文章标注 Early Access | 当前公开稳定文档主要描述 DCR；CIMD 未确认 | 当前公开文档未找到 CIMD 支持证据 |
| DCR（兼容） | 支持 | 支持；开放注册有安全约束 | 支持；MCP 旧流程需开放注册 | 未确认 |
| RFC 8707 Resource Indicator | 实验性支持；可绑定 Audience | 需要启用 Resource Parameter Compatibility Profile | 当前文档未确认与新 MCP CIMD 流程兼容 | 已公开支持 Resource Indicators |
| 当前 MCP 2026-07-28 完整兼容 | 官方标记 Experimental | CIMD Early Access，尚不能按 GA 能力验收 | 尚未证明满足 CIMD 优先流程 | 尚未证明满足 CIMD 优先流程 |
| 运行方式 | 自托管/自行运维 | 托管 SaaS | 托管/自托管选项需结合版本确认 | 托管/自托管 |

### 2.1 Keycloak

公开资料确认：
- OIDC Discovery、Authorization Code、PKCE、JWKS、Introspection、Revocation 和 DCR 均有标准端点。
- 当前版本通过 `--features=cimd` 启用 CIMD；通过 `--features=resource-indicators` 启用 RFC 8707。
- 官方 MCP 集成指南将 MCP 2026-07-28 的 Keycloak 支持状态标记为 Experimental，CIMD 和 Resource Indicators 均是实验性功能。
- 官方文档指出 ChatGPT 的 CIMD 元数据与当前 Keycloak 解析逻辑存在差异：ChatGPT 使用 `token_endpoint_auth_methods_supported`，Keycloak 当前要求/识别 `token_endpoint_auth_method`；官方说明需要定制 Client Policy Executor 才能兼容。

初步判断：适合希望身份平台自托管、拥有部署和升级控制权的团队；但当前版本的 CIMD / Resource Indicators 实验性状态及 ChatGPT 客户端兼容问题必须通过指定版本 PoC 验证，不能直接作为“已生产就绪”结论。

官方资料：
- OIDC endpoints：<https://www.keycloak.org/securing-apps/oidc-layers>
- MCP integration / compliance：<https://www.keycloak.org/securing-apps/mcp-authz-server>
- Client registration：<https://www.keycloak.org/securing-apps/client-registration>

### 2.2 Auth0

公开资料确认：
- 支持 OIDC、Authorization Code + PKCE 和 Refresh Token Rotation。
- 官方 2026-11-23 文章说明 Auth0 支持 MCP CIMD；文章发布时标注 CIMD dynamic registration 为 Early Access。
- MCP 客户端发送 RFC 8707 的 `resource` 参数时，需要启用 Resource Parameter Compatibility Profile，否则可能回退到 UserInfo Audience 并导致授权失败。
- Auth0 的 DCR 属于 Open Dynamic Registration；如果启用旧 DCR，任何调用方都可能创建应用，需要谨慎评估。新流程应优先使用 CIMD，并根据客户端需要选择动态或管理员预导入模式。

初步判断：如果优先托管服务、减少身份基础设施运维，Auth0 是候选；但 CIMD Early Access 状态、资源 Audience 行为、租户区域/套餐能力、动态/手动注册方式和费用需要实际账户验证后才能确定。

官方资料：
- MCP CIMD（2026-11-23）：<https://auth0.com/blog/registering-mcp-clients-with-cimd-in-auth0/>
- MCP Resource Audience 配置：<https://support.auth0.com/center/s/article/mcp-audience-error-with-auth0>
- DCR 官方说明：<https://auth0.com/docs/get-started/applications/dynamic-client-registration>

### 2.3 ZITADEL

公开资料确认：
- OIDC、PKCE、Introspection、Revocation 均有文档。
- DCR（RFC 7591）可用，但默认关闭；其 MCP 旧流程的匿名动态注册需要启用 Open Registration，并依赖实例限流和 Redirect URI scheme 策略。
- 当前已检索到的稳定文档主要覆盖 DCR；没有找到足以证明当前稳定版本支持 CIMD 和新 MCP 资源指示流程的官方资料。

初步判断：不能仅凭其 OIDC/OAuth 能力就认定满足当前 MCP 客户端注册标准。若选择，需要先确认 CIMD 或完整预注册方案、Resource Indicator 到 Audience 的映射，以及开放注册的风险控制。

官方资料：
- DCR：<https://zitadel.com/docs/guides/integrate/dynamic-client-registration>
- Introspection：<https://zitadel.com/docs/guides/integrate/token-introspection>
- Endpoints：<https://zitadel.com/docs/apis/openidoauth/endpoints>

### 2.4 Logto

公开资料确认：
- OIDC Provider、Discovery、PKCE、Resource Indicators、Token Introspection 和 Revocation 有公开文档。
- 本轮公开资料检索未找到 Logto 对 CIMD 或 MCP 当前客户端注册流程的明确支持声明。

初步判断：可作为 OIDC/Resource Indicator 候选，但在确认 CIMD、客户端注册和 MCP Audience 绑定前，不进入首选名单。

官方资料：
- Core Service / OpenID features：<https://docs.logto.io/concepts/core-service>
- Opaque Token / Introspection：<https://docs.logto.io/concepts/opaque-token>

## 3. 当前建议

当前没有足够证据直接批准某个供应商作为生产身份平台：

- **自托管优先**：先对 Keycloak 做 PoC，重点验证指定版本的 CIMD、RFC 8707、MCP 2026-07-28、ChatGPT/Claude 客户端元数据兼容性，以及升级后实验性功能的稳定性。
- **托管优先**：先对 Auth0 做 PoC，重点确认当前租户是否已开放 CIMD Early Access、RFC 8707 Resource Parameter Compatibility Profile、MCP Resource Audience、PKCE、Refresh Token Rotation、撤销和成本限制。
- ZITADEL / Logto 暂列备选，不在没有 CIMD 或预注册完整方案证据前进入实现阶段。

不应在没有用户确认部署方式和供应商账户可用性的情况下，直接在代码中绑定某家厂商 SDK、域名或环境变量。

## 4. 供应商 PoC 验收矩阵

选定候选后，在独立测试租户/测试 Realm 完成，不连接生产用户或生产凭证：

1. OIDC Discovery：Issuer 精确匹配、JWKS 获取与轮换。
2. Authorization Code + PKCE S256：State、Nonce、Redirect URI 校验。
3. OAuth AS Metadata：正确公布 Authorization、Token、JWKS、Revocation、Introspection（如支持）和 CIMD 能力。
4. CIMD：HTTPS Client ID URL、元数据内容/大小、Client ID 精确匹配、Redirect URI 白名单、缓存策略、DNS/SSRF 防护。
5. Resource Indicator：授权和 Token 请求均携带 `resource`；Access Token 的 `aud` 必须绑定到目标 MCP Server；另一个 MCP Server 的 Token 必须被拒绝。
6. Scope：Scope 最小授权、未知 Scope 拒绝、Scope 变更后旧授权行为。
7. Token 生命周期：Access Token 过期、Refresh Token Rotation、重用检测、Logout、Revocation 和授权撤销传播。
8. 客户端兼容：必须覆盖 Claude Code、Claude Desktop、ChatGPT，以及一个标准 MCP SDK Client（协议基准）；逐个记录实际客户端版本、传输方式、客户端注册方式（CIMD / 预注册 / DCR 回退）、授权与 Token 请求、成功/拒绝用例和证据。不得把一个客户端的成功结果外推到其他客户端。
9. 服务隔离：OIDC ID Token 不得被 MCP Resource Server 接受为 Access Token；不同 Issuer 的 client credentials 不得混用。
10. 运维：域名/Issuer 迁移、JWKS 轮换、身份服务不可用、备份恢复、限流和费用/配额。

### 通过标准

- 所有 MCP MUST 项必须通过；SHOULD 项必须有通过证据或明确例外评审。
- Token 的 `iss`、`aud`、`exp`、`nbf`、签名、Scope、客户端和授权状态均经过服务端校验。
- 资源 Audience 错误、Issuer 错误、Scope 不足、授权撤销和 Token 过期均明确拒绝。
- 不能只凭“支持 OIDC”“支持 OAuth 2.0”或供应商宣传页标记为 MCP 兼容。
- Mock 测试、官方文档确认、供应商测试租户 PoC 和生产环境真实联调分开记录。

## 5. 已确认决策与尚待确认

已确认：
- 身份服务采用托管 SaaS。
- Auth0 作为首选 PoC 候选；这不是生产供应商最终批准。
- 首批客户端范围固定为 Claude Code、Claude Desktop、ChatGPT，以及一个标准 MCP SDK Client（协议基准）。
- 测试必须分别记录各客户端实际版本与能力，不允许用一个客户端的结果代表全部客户端。
- PoC 使用独立测试租户、虚构用户和虚构业务数据；不连接生产用户、生产凭证或生产业务系统。

尚待确认：
- 是否已有可用 Auth0 账户，且能创建独立测试租户/应用。
- Auth0 测试租户是否已开放 CIMD Early Access；如未开放，需评估预注册作为受控替代路径，并记录其与动态客户端发现的差异。
- 是否允许配置专用测试回调域名；若暂时没有，先使用本地回调/隧道方案并单独记录风险。
- PoC 的 Auth0 区域、套餐限制、M2M/API 配额和成本边界。

在这些外部条件具备前，不创建生产身份租户、不配置生产域名、不启用开放 DCR，也不把 Auth0 SDK、Issuer 或租户值写入正式应用配置。


## 6. Auth0 测试租户配置确认与代码接入进度

用户已确认以下测试租户配置完成（配置事实来自用户确认，尚未由本仓库自动读取 Auth0 Dashboard 验证）：

- Auth0 托管租户已创建，Issuer 使用该租户的 OIDC Issuer。
- 独立 MCP API Identifier：`http://127.0.0.1:8081/mcp`。
- Resource Parameter Compatibility Profile：已开启。
- Client ID Metadata Document Registration：已开启；开放 DCR 保持关闭。
- MCP API Permissions：`tools:read`、`tools:call` 已添加。
- PoC 使用 RS256 签名；正式代码只接受 RS256 Access Token。

当前分支新增资源服务器验证基础：
- 从配置的 Issuer 执行 OIDC Discovery，并按发现文档获取 JWKS。
- 只接受 RS256 签名，校验 Issuer、MCP Resource Audience、签名、过期时间和 nbf。
- 发布 RFC 9728 `/.well-known/oauth-protected-resource/mcp`。
- `tools/list` 要求 `tools:read`，`tools/call` 要求 `tools:call`；批量 JSON-RPC 请求逐项合并检查所需 Scope。
- Auth0 配置通过环境变量注入，不将租户 Secret 或 Access Token 放入仓库。

仍未完成/未验证：
- 使用本地生成 RSA 密钥和虚构 Claims 的自动化测试、全 Workspace 类型检查、Lint、回归测试、依赖审计及 Docker 构建均已通过 PR #23 CI Run #48562851105。该结果不代表 Auth0 真实租户联调。
- Auth0 Discovery / JWKS 真实端点连通性、真实 Access Token Audience 和 Scope 尚未通过本地测试报告确认。
- JWT Access Token 的即时撤销状态尚未接入在线复核；自包含 JWT 在过期前的撤销传播必须单独验证，不能宣称已支持即时撤销。
- CIMD 是否被 Auth0 AS Metadata 实际声明，以及 Claude Code、Claude Desktop、ChatGPT、标准 MCP SDK Client 的真实注册/授权/Tool 调用均待逐客户端测试。
- 本阶段不把 Auth0 Management API Audience 当作 MCP Resource，也不启用开放 DCR。


## 7.1 Auth0 Discovery / JWKS 真实检查（2026-12-15）

用户提供的 `bun run auth01:negative` 输出显示 `discovery-issuer-jwks` PASS（911ms）：Auth0 Discovery 的 Issuer 与配置精确匹配，JWKS HTTPS 端点可访问且包含符合脚本要求的 RSA signing key/kid。其余 6 项因未配置独立测试 Token 而 SKIP，因此本次没有完成真实 Access Token Audience、Scope、过期或撤销验证。该检查只证明 Discovery/JWKS 连通和密钥结构，不等同于 JWT 签名验收或完整 Resource Server E2E。

## 7. 标准 MCP SDK Client 真实联调进展（2026-12-11）

用户在独立 Auth0 测试租户中完成标准 MCP SDK Client 正向联调，结果如下：

- OAuth Authorization：passed
- Resource Audience：accepted by MCP Resource Server
- `tools/list`：passed
- 只读 `ping` Tool Call：passed
- 发现工具：`ping`、`import_trademark_excel`
- 注册路径：管理员手工导入 CIMD；客户端基于 `@modelcontextprotocol/client@2.4.0`，使用 Streamable HTTP。
- 浏览器成功回调本机 `localhost:8090/callback`；回调监听支持 IPv4/IPv6 loopback。
- PoC 脚本确认 Access Token 仅驻留进程内存，不输出、不写盘。

本结果证明标准 SDK 的正向 OAuth 授权与 MCP 资源访问链路已真实跑通，不证明负向 Audience/Issuer/Scope/过期/撤销测试已通过，也不代表 Claude Code、Claude Desktop、ChatGPT 已完成兼容性验证。AUTH-01 继续保持进行中，不能标记为整体完成或生产就绪。


## 8. 资源服务器负向自动化测试与撤销能力边界（2026-12-11）

PR #29 已合并，Required CI Gate Run #316 全绿。新增本地自动化负向测试覆盖错误 Resource Audience、错误 Issuer、过期 Token、未来 `nbf`、错误签名、非 RS256 算法、格式错误 Token、OIDC Discovery Issuer 不匹配，以及 MCP Middleware 的缺失/无效 Bearer Token、缺失 `tools:read`、缺失 `tools:call`。测试断言 401/403、WWW-Authenticate Scope Challenge 和错误响应脱敏。

这些是使用本地 RSA 测试密钥和虚构 Token 的自动化测试，不是 Auth0 真实 Token 的负向 E2E，也不是各 MCP 客户端的真实兼容性结果。

**撤销能力限制：** 当前 Resource Server 没有在线 Introspection，也没有本地 JWT denylist / 授权撤销状态存储。已签发且未过期的自包含 JWT 在当前设计下可能持续有效至过期。即时撤销尚未实现和验证，必须单独设计撤销机制、缓存窗口及 fail-closed 策略，并在独立 Auth0 测试租户中进行真实 E2E。

AUTH-01 继续保持进行中，不得标记为整体完成或生产就绪。


## 7.2 Auth0 Discovery / JWKS 复测（2026-12-15）

用户再次运行 `bun run auth01:negative`，结果为 1 PASS / 0 FAIL / 6 SKIP / 0 KNOWN_LIMITATION。`discovery-issuer-jwks` PASS（1875ms）；其余有效 Token、错误 Audience、缺失 `tools:read`、缺失 `tools:call`、过期 Token、撤销 Token 六项均因相应环境变量未设置而 SKIP。测试 Issuer 为 `https://dev-qg1cg01knc5rb7g3.us.auth0.com/`，Resource 为 `http://127.0.0.1:8081/mcp`。

本次属于对 Discovery/JWKS 的再次真实连通性检查，不是新的 Access Token 验证。`.env.local not found` 仅是环境文件加载提示；六项 SKIP 的直接原因是测试 Token 环境变量未设置。Audience、Scope、过期与撤销语义仍待真实 Token 验收，AUTH-01 继续保持进行中。


## 7.3 Auth0 Discovery / JWKS 第三次检查及 Token 测试暂停（2026-12-15）

用户第三次运行 `bun run auth01:negative`，结果为 1 PASS / 0 FAIL / 6 SKIP / 0 KNOWN_LIMITATION。Discovery/Issuer/JWKS 用例 PASS（1590ms）；有效 Access Token、错误 Audience、缺失 `tools:read`、缺失 `tools:call`、过期 Token、撤销 Token 六项仍因对应环境变量未设置而 SKIP。该结果仅再次证明 Discovery/JWKS 端点连通和密钥结构可访问，不证明真实 Access Token 验证通过。

用户已明确要求暂停 Auth0 真实 Token 测试。Audience、Scope、过期与撤销语义保留为待恢复事项；当前不要求继续准备或执行 Token 负向用例，也不得将 SKIP 计作通过。

下一步转向 Claude Code、Claude Desktop、ChatGPT 逐客户端真实兼容性验收。每个客户端单独记录准确版本/构建号、操作系统、Streamable HTTP、注册路径、授权结果、`tools/list`、只读 `ping` 和实际执行的负向结果。没有真实客户端证据的项目保持待验证；标准 SDK 历史正向结果不能替代真实客户端结果。
