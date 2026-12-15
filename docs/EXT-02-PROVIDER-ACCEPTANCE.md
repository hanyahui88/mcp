# EXT-02：外部 Provider 真实验收记录

- 验收任务：EXT-02
- 记录日期：2026-12-14
- 状态：进行中；本文件不将 Mock/CI 结果计作真实 E2E
- 已确认 Provider 范围：Auth0、本地部署 OpenBao Transit、Qwen、阿里云 OSS
- 明确不纳入本轮：DeepSeek、Claude、AWS S3、Cloudflare R2

## 1. 验收原则

1. 每个 Provider 分别记录配置、真实网络请求、正向能力、负向能力、权限边界和证据。
2. Mock 单测、CI 集成测试、供应商测试租户 PoC、部署环境真实 E2E 是不同证据等级，不得互相替代。
3. 不在聊天、仓库、测试报告或日志中记录 Access Key、API Key、OpenBao Token、OAuth Token、Cookie 或完整密文。
4. 真实测试使用专用租户/凭证/测试对象；不得使用生产数据或执行可能产生不可逆费用的压测。
5. 任何未实际执行的项目均保持“待验证”，不能依据配置文件存在或供应商文档标记通过。
6. 每项测试记录时间、环境标识（不含秘密）、版本/区域、结果、脱敏错误码和可复核证据位置。

## 2. 当前已知配置与代码边界

### 2.1 Auth0

- AUTH-01 已有标准 MCP SDK Client 正向真实 OAuth 联调记录；具体历史记录见 docs/AUTH-01-PROVIDER-EVALUATION.md。
- 该记录不等于所有客户端兼容性通过，也不证明即时撤销 JWT 已实现。
- Discovery/Issuer/JWKS 已完成三次真实连通性检查；Auth0 真实 Token 的 Audience、Scope、错误 Token 拒绝、撤销/过期语义按用户指示暂时暂停，保留已有 SKIP 证据，后续恢复时再验。当前继续推进 Claude Code、Claude Desktop、ChatGPT 的逐客户端兼容性验收。
- 不得将 ID Token 当作 MCP Access Token；不得把 Auth0 Management API Audience 当作 MCP Resource。

### 2.2 OpenBao Transit（本地部署）

- Web/Worker 配置入口：OPENBAO_ADDR、OPENBAO_TOKEN、OPENBAO_TRANSIT_MOUNT、OPENBAO_TRANSIT_KEY、OPENBAO_TIMEOUT_MS。
- 默认 mount 为 transit，默认 key 名示例为 mcp-credentials；实际值以部署配置为准。
- App Token 仅应具有 Key metadata read、encrypt、decrypt、rewrap 权限；Key 需为 aes256-gcm96、非 derived、支持加解密、禁止删除/导出/明文备份，并保留历史版本解密能力。
- Key rotation 必须由独立 operator 身份执行，不把 operator Token 注入常规 Web/Worker 运行环境。
- 用户已说明 OpenBao 已改为本地部署并修复此前访问问题；本轮仍需从 Web/Worker 实际网络位置验证，不据此直接标记通过。

### 2.3 Qwen

- Qwen Adapter 使用阿里云百炼 OpenAI-compatible Chat Completions API。
- 已确认本轮测试 Base URL：`https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`。
- 已确认本轮测试 Model ID：`qwen3.8-flash`。
- API Key 仅通过 Secret Manager/Provider Credential 注入，不记录在仓库或验收证据中。
- SaaS BYOK 运行时通过 Provider Config + Provider Credential 取 Key；独立 Runtime 的 QWEN_API_KEY 环境变量不是 SaaS 凭证已绑定的证据。
- 需验证正常对话、模型/endpoint 配置错误、无效 Key、超时和供应商配额/限流响应；不得通过故意耗尽真实账户配额来测试。

### 2.4 阿里云 OSS

用户确认测试 Bucket：zy-file2026。

| 项目 | 已提供值 |
|---|---|
| Endpoint | oss-cn-guangzhou.aliyuncs.com |
| Region | oss-cn-guangzhou |
| Bucket | zy-file2026 |
| Public base URL | https://zy-file2026.oss-cn-guangzhou.aliyuncs.com |
| Presign enabled | false |
| 配置的 presign seconds | 604800 |

重要实现差异：

- `ali-oss` 已启用 Signature V4（`authorizationV4: true`）；SDK 使用 OSS 专用 Region ID `oss-cn-guangzhou`。Adapter 对历史 `cn-guangzhou` 输入自动补齐 `oss-` 前缀。

- SaaS packages/storage Factory 读取 STORAGE_* 环境变量，而不是用户提供的 OSS_* YAML 属性。部署系统必须显式映射。
- 当前 OssObjectStorage.signedDownloadUrl 对有效期限制为 1–86,400 秒。用户配置的 604,800 秒（7 天）超过 Adapter 上限；签名 URL 验收使用不超过 3,600 秒的测试值，不能将该值直接传入 Adapter。
- presign-enabled、public-base-url 和 legacy-path-prefix 不是当前 parseStorageConfig 的输入字段；它们属于上层部署/业务配置，不能假定由 ObjectStorage Factory 自动生效。
- 本轮对象 Key 固定使用 ext-02-acceptance/<run-id>/...。禁止覆盖此前对象；删除用例只删除当前 Run ID 创建的对象。
- 不将 Bucket 设为公共读作为测试捷径。验证签名 URL 时使用私有对象和短时签名。

### 2.5 自动化 Smoke 覆盖范围

`bun run ext02:smoke` 提供部署网络中的直接 Adapter 验收入口：
- OpenBao：健康与 Key metadata、合成凭证加解密、AAD 不匹配拒绝、独立受限 Token 权限拒绝；配置独立验收 Key / App Token / Operator Token 后，可执行 Key Rotation、旧版本解密和 Rewrap 到新版本。
- Qwen：使用已确认的 Base URL/Model 发起真实 Chat Completion；可选验证无效 Key、虚构 Model、错误 endpoint 和 1ms 请求超时。
- OSS：在本 Run ID 前缀内上传、Head、下载、SHA-256、900 秒签名 URL 下载、1 秒签名 URL 过期拒绝、独立受限 RAM 身份读取拒绝和删除后不存在检查。
- Auth0 使用独立的 `bun run auth01:negative` 检查真实租户 Discovery/JWKS、有效 Token（可选）、错误 Audience、缺失 Scope、过期 Token 和撤销后的 Access Token 观察；正向交互授权仍使用 `bun run auth01:sdk-client`。
- 新增的负向测试入口和开关仅表示测试能力已实现；未在真实部署环境执行并取得结果前，验收矩阵仍保持待验证。

脚本的 PASS 仅证明相应 Adapter 级 Smoke 用例在执行环境成功；不等于 SaaS Provider Credential/BYOK 管理链路、应用级 presign 开关、Auth0 完整授权矩阵或轮换流程已通过。未配置项为 SKIP，不能计作通过。所有矩阵项目仍以真实证据为准。

## 3. 验收矩阵

状态定义：待验证、通过、失败、不适用。只有附带可复核真实证据才可改为“通过”。

| Provider | 验收项 | 当前状态 | 证据/备注 |
|---|---|---|---|
| Auth0 | Discovery、Issuer、JWKS 连通性与密钥结构 | 通过（真实端点检查） | 2026-12-15 `bun run auth01:negative`：`discovery-issuer-jwks` PASS，911ms；该脚本检查 Discovery Issuer 精确匹配、JWKS HTTPS 连通及 RSA/kid 结构，不等同于真实 Access Token 签名验证 |
| Auth0 | MCP Resource Audience 与 Scope 正向/负向 | 暂停（待恢复） | 本地自动化 + 历史标准 SDK 正向记录保留；真实 Token 用例未执行，最近三次 `auth01:negative` 均为 6 SKIP。按用户指示暂缓，不计为通过；恢复时重新准备独立测试凭证。 |
| Auth0 | Token 过期、撤销和传播语义 | 暂停（待恢复） | 最近一次 `expired-access-token-rejected` 与 `revoked-access-token-observation` 均 SKIP；按用户指示暂缓。恢复时需区分本地 MCP 授权撤销与 Auth0 Grant/Refresh Token Family 撤销。 |
| Auth0 | 标准 MCP SDK Client 正向授权 | 已有历史正向记录 | 详见 AUTH-01 评估文档；需核对本次部署基线 |
| Auth0 | 其他目标客户端兼容性 | 待验证 | 每个客户端独立记录版本和证据 |
| OpenBao | 本地服务健康、未封印、Key metadata | 通过（Smoke） | `ext02-20261214115223-ba1226bd`：`transit-health-key-wrap-unwrap-aad` PASS，147ms；此结果仅覆盖脚本实际执行的本地 Transit 正向检查 |
| OpenBao | App Token encrypt/decrypt/rewrap | 部分通过 | 本次 Transit 正向加解密/AAD 用例 PASS；独立 rewrap 与轮换后旧密文解密仍待验证 |
| OpenBao | 错误权限被拒绝 | 通过（Smoke） | `ext02-20261214122325-03f31e69`：`restricted-token-denied` PASS，2ms；独立受限 Token 的拒绝路径已验证 |
| OpenBao | 轮换后旧密文仍可解密、rewrap 到新版本 | 延期处理（已失败，待后续排查） | 本轮暂不处理。保留 `ext02-20261215013934-7f2b8ca7`：`key-rotation-old-decrypt-rewrap-new-version` FAIL，51ms，脱敏错误 `KEY_UNAVAILABLE`；恢复处理时再定位失败阶段并核对专用 App/Operator Token 权限与测试 Key metadata；不得轮换业务 Key |
| Qwen | 正常 Chat Completion | 通过（Smoke） | `ext02-20261214115223-ba1226bd`：`chat-completion` PASS，802ms；仅证明当前 Adapter 真实请求成功 |
| Qwen | 无效 Key / 错误 Model / 错误 endpoint | 通过（Adapter Smoke） | `ext02-20261215013934-7f2b8ca7`：无效 API Key 92ms、无效 Model 103ms、错误 endpoint 103ms，均 PASS；仅证明当前 Adapter 级错误拒绝 |
| Qwen | 超时、限流/配额响应 | 部分通过 | `ext02-20261215013934-7f2b8ca7`：`request-timeout` PASS，8ms；真实 429/配额响应仍待供应商安全可控证据，不得主动耗尽配额 |
| OSS | 上传、Head、下载及 SHA-256 一致 | 通过 | `ext02-20261214115223-ba1226bd`：Put 245ms、Head 49ms、Get/SHA-256 49ms，均 PASS |
| OSS | 签名 URL 下载与过期拒绝 | 通过（Adapter Smoke） | `ext02-20261215013934-7f2b8ca7`：签名创建/下载 PASS；`presign-expired-rejected` PASS，2551ms，过期 URL 被拒绝 |
| OSS | 删除当前 Run 创建的对象 | 通过 | `delete` 51ms、`delete-verify-head` 51ms，均 PASS；仅清理本次 Run ID 前缀对象 |
| OSS | 无权限请求被拒绝 | 通过（Adapter Smoke） | `ext02-20261215013934-7f2b8ca7`：`restricted-ram-read-denied` PASS，97ms；独立受限 RAM 身份读取被拒绝 |
| OSS | Bucket/Region/Endpoint 错误处理 | 待验证 | 使用无效测试配置，不更改真实 Bucket |


## 4. 本次真实 Smoke 证据

本节按执行批次保留证据；较早批次不因后续重测而删除，最新结果见 4.4。

### 4.1 执行摘要

| 字段 | 内容 |
|---|---|
| Run ID | `ext02-20261214115223-ba1226bd` |
| Execution date | 2026-12-14（按执行输出记录；输出未提供具体时区时间） |
| Command | `bun run ext02:smoke` |
| Result | **9 PASS / 0 FAIL / 2 SKIP** |
| Evidence source | 用户提供的部署环境终端 Smoke 输出；未将 Mock/CI 结果计入本次真实联调 |
| Cleanup | OSS `delete` 与 `delete-verify-head` 均 PASS；本次 Run ID 对象已删除并验证不存在 |

### 4.2 分项结果

| Provider | Case | Result | Duration / Details |
|---|---|---|---|
| OpenBao | `transit-health-key-wrap-unwrap-aad` | PASS | 147ms |
| OpenBao | `restricted-token-denied` | SKIP | `OPENBAO_DENIED_TEST_TOKEN_NOT_SET` |
| Qwen | `chat-completion` | PASS | 802ms |
| Qwen | `invalid-api-key-rejected` | SKIP | `SET_QWEN_INVALID_KEY_TEST_1_TO_ENABLE` |
| OSS | `put` | PASS | 245ms |
| OSS | `head` | PASS | 49ms |
| OSS | `get-checksum` | PASS | 49ms |
| OSS | `presign-create` | PASS | 45ms |
| OSS | `presign-download` | PASS | 226ms |
| OSS | `delete` | PASS | 51ms |
| OSS | `delete-verify-head` | PASS | 51ms |

### 4.3 证据边界与后续事项

- 本次 OSS 正向流程覆盖 Put、Head、Get/SHA-256、V4 签名 URL 创建与下载、Delete 及删除后 Head 验证。测试对象限定在 `ext-02-acceptance/ext02-20261214115223-ba1226bd/`。
- 本次未验证签名 URL 过期后的拒绝行为、OSS 受限 RAM 权限拒绝、错误 Bucket/Region/Endpoint 行为。
- OpenBao 正向 Transit Smoke 已通过；受限 Token 权限拒绝因未配置独立测试 Token 而 SKIP；独立 rewrap 和 Key rotation 仍待执行。
- Qwen 正常 Chat Completion 已通过；无效 Key 用例因未启用而 SKIP；错误 Model/endpoint、超时和限流/配额仍待验证。
- Auth0 不在本次 Smoke 脚本覆盖范围内，仍按 AUTH-01 与 Runbook 单独验收。
- 终端提示 `.env.local not found. Continuing without it.`，但本次已执行的 Provider 请求结果如上；该提示本身不计作测试失败，也不作为配置完整性的证明。

### 4.4 第二次真实 Smoke（最新）

| 字段 | 内容 |
|---|---|
| Run ID | `ext02-20261214122325-03f31e69` |
| Execution date | 2026-12-14（终端输出未提供时区时间） |
| Command | `bun run ext02:smoke` |
| Result | **11 PASS / 0 FAIL / 0 SKIP** |
| Evidence source | 用户提供的部署环境终端 Smoke 输出；未将 Mock/CI 结果计入本次真实联调 |
| Environment note | 终端提示 `.env.local not found. Continuing without it.`；该提示不影响本次 11 项实际结果，也不证明环境变量文件存在 |
| Cleanup | OSS `delete` 与 `delete-verify-head` 均 PASS；脚本验证本 Run ID 测试对象删除后不存在 |

| Provider | Case | Result | Duration |
|---|---|---|---|
| OpenBao | `transit-health-key-wrap-unwrap-aad` | PASS | 96ms |
| OpenBao | `restricted-token-denied` | PASS | 2ms |
| Qwen | `chat-completion` | PASS | 1185ms |
| Qwen | `invalid-api-key-rejected` | PASS | 89ms |
| OSS | `put` | PASS | 269ms |
| OSS | `head` | PASS | 50ms |
| OSS | `get-checksum` | PASS | 55ms |
| OSS | `presign-create` | PASS | 26ms |
| OSS | `presign-download` | PASS | 234ms |
| OSS | `delete` | PASS | 55ms |
| OSS | `delete-verify-head` | PASS | 52ms |

本批次确认 OpenBao 受限 Token 权限拒绝和 Qwen 无效 API Key 拒绝两项负向用例通过；此前对应的 SKIP 已由本次真实执行覆盖。OSS 完整对象生命周期和签名下载再次通过。签名 URL 过期拒绝、OSS 受限 RAM 权限、错误 Bucket/Region/Endpoint、OpenBao 独立 rewrap/Key rotation、Qwen 错误 Model/endpoint/超时/限流，以及 Auth0 仍未完成。


**延期事项：** OpenBao 独立 Key Rotation/Rewrap 本轮暂缓处理。最近真实失败证据为 Run ID `ext02-20261215013934-7f2b8ca7`，用例 `key-rotation-old-decrypt-rewrap-new-version`，`KEY_UNAVAILABLE`（51ms）。该项保持未通过、待后续排查；按用户指示暂不处理，不阻塞本轮继续推进 EXT-02 的 Auth0 真实 Token 与客户端兼容性验收，也不得轮换业务 Key。



### 4.6 Auth0 真实 Discovery / JWKS 检查（2026-12-15）

| 字段 | 内容 |
|---|---|
| Command | `bun run auth01:negative` |
| Result | **1 PASS / 0 FAIL / 6 SKIP / 0 KNOWN_LIMITATION** |
| Evidence source | 用户提供的部署环境终端输出 |
| Issuer | `https://dev-qg1cg01knc5rb7g3.us.auth0.com/`（公开 Issuer URL） |
| Resource | `http://127.0.0.1:8081/mcp` |
| Environment note | `.env.local not found` 仅为环境文件提示；Discovery/JWKS 请求实际成功 |

| Case | Result | Duration / Detail |
|---|---|---|
| `discovery-issuer-jwks` | PASS | 911ms；Issuer 精确匹配，Discovery 与 JWKS 成功响应，存在符合预期的 RSA signing key/kid |
| `valid-access-token-tools-list` | SKIP | `MCP_AUTH_VALID_ACCESS_TOKEN_NOT_SET` |
| `wrong-audience-token-rejected` | SKIP | `MCP_AUTH_WRONG_AUDIENCE_TOKEN_NOT_SET` |
| `missing-tools-read-scope-rejected` | SKIP | `MCP_AUTH_MISSING_READ_SCOPE_TOKEN_NOT_SET` |
| `missing-tools-call-scope-rejected` | SKIP | `MCP_AUTH_MISSING_CALL_SCOPE_TOKEN_NOT_SET` |
| `expired-access-token-rejected` | SKIP | `MCP_AUTH_EXPIRED_TOKEN_NOT_SET` |
| `revoked-access-token-observation` | SKIP | `MCP_AUTH_REVOKED_ACCESS_TOKEN_NOT_SET` |

本次仅证明 Auth0 Discovery/Issuer/JWKS 端点及密钥结构可访问；没有真实 Access Token 被 Resource Server 验证，不能据此宣称 Audience、Scope、过期或撤销验收通过。下一轮需配置独立测试 Token 后重新执行。

### 4.7 Auth0 Discovery / JWKS 复测（2026-12-15）

用户再次提供 `bun run auth01:negative` 输出，结果为 1 PASS / 0 FAIL / 6 SKIP / 0 KNOWN_LIMITATION。`discovery-issuer-jwks` 再次 PASS（1875ms）；有效 Access Token、错误 Audience、缺失 `tools:read`、缺失 `tools:call`、过期 Token、撤销 Token 六项仍因对应环境变量未设置而 SKIP。Issuer 与 Resource 配置分别为 `https://dev-qg1cg01knc5rb7g3.us.auth0.com/` 和 `http://127.0.0.1:8081/mcp`。

`.env.local not found` 是 Node.js 环境文件加载提示；脚本实际报告的六个 Token 环境变量未设置，才是这些用例 SKIP 的直接原因。本次复测仅再次确认 Discovery/Issuer/JWKS 端点和密钥结构可访问，没有增加真实 Token 验证证据；不得将 SKIP 计为通过。

## 5. 完成标准

- Auth0、OpenBao、Qwen、OSS 的启用能力均有真实部署证据。
- 正向与负向权限/配置用例均完成；每个 Provider 的已知能力限制和运维配置已记录。
- OSS 测试对象已清理，或保留清单明确记录对象、原因和负责人。
- 不存在凭证泄露；测试日志已检查。
- 失败项有明确责任边界、复现条件和后续处理，不得将“配置成功”写成“端到端通过”。
- docs/DEVELOPMENT-PLAN.md 只有在证据齐全后才能将 EXT-02 标记为已完成并通过验收。

## 6. 证据记录模板

每个真实用例按以下格式追加记录：

| 字段 | 内容 |
|---|---|
| Run ID | 例如 ext02-20261214-01 |
| Provider / Case | Provider 和矩阵验收项 |
| Execution time | 带时区时间 |
| Environment | Web/Worker 部署标识，不含密钥 |
| Result | PASS / FAIL / BLOCKED |
| Response | HTTP 状态/稳定错误码/耗时，不含请求秘密 |
| Evidence | 脱敏日志、测试报告或截图存放位置 |
| Cleanup | 测试对象/临时配置清理结果 |


### 4.5 第三次真实 Smoke（2026-12-15）

| 字段 | 内容 |
|---|---|
| Run ID | `ext02-20261215013934-7f2b8ca7` |
| Execution date | 2026-12-15（终端输出未提供具体时区时间） |
| Command | `bun run ext02:smoke` |
| Result | **16 PASS / 1 FAIL / 0 SKIP** |
| Evidence source | 用户提供的部署环境终端输出；未将 Mock/CI 结果计入真实联调 |
| Environment note | `.env.local not found. Continuing without it.` 是环境文件提示；实际执行结果以各用例状态为准 |
| OSS cleanup | `delete` 与 `delete-verify-head` 均 PASS；脚本验证本 Run ID 对象删除后不存在 |

| Provider | Case | Result | Duration / Detail |
|---|---|---|---|
| OpenBao | `transit-health-key-wrap-unwrap-aad` | PASS | 159ms |
| OpenBao | `restricted-token-denied` | PASS | 2ms |
| OpenBao | `key-rotation-old-decrypt-rewrap-new-version` | FAIL | 51ms；`KEY_UNAVAILABLE`，脚本当前无法定位失败阶段 |
| Qwen | `chat-completion` | PASS | 1278ms |
| Qwen | `invalid-api-key-rejected` | PASS | 92ms |
| Qwen | `invalid-model-rejected` | PASS | 103ms |
| Qwen | `invalid-endpoint-rejected` | PASS | 103ms |
| Qwen | `request-timeout` | PASS | 8ms |
| OSS | `put` / `head` / `get-checksum` | PASS | 294ms / 50ms / 48ms |
| OSS | `presign-create` / `presign-download` | PASS | 26ms / 269ms |
| OSS | `presign-expired-rejected` | PASS | 2551ms |
| OSS | `restricted-ram-read-denied` | PASS | 97ms |
| OSS | `delete` / `delete-verify-head` | PASS | 51ms / 46ms |

本批次新增确认 Qwen 错误 Model、错误 endpoint、客户端超时均通过；OSS 签名过期拒绝及受限 RAM 读取拒绝均通过。OpenBao Key Rotation/Rewrap 是唯一失败项，错误为 `KEY_UNAVAILABLE`，目前证据不能判断发生于 Key metadata read、App Token encrypt/decrypt/rewrap、Operator rotate 或轮换后 metadata read。Auth0 另行执行 `bun run auth01:negative`：Discovery/Issuer/JWKS PASS；有效 Token、错误 Audience、缺失 Scope、过期 Token、撤销 Token 共 6 项 SKIP，均因对应 Token 环境变量未设置，不能计作通过。



### 4.8 Auth0 Discovery / JWKS 第三次检查及 Token 测试暂停（2026-12-15）

用户再次运行 `bun run auth01:negative`，本次结果为 **1 PASS / 0 FAIL / 6 SKIP / 0 KNOWN_LIMITATION**。`discovery-issuer-jwks` PASS（1590ms）；有效 Access Token、错误 Audience、缺失 `tools:read`、缺失 `tools:call`、过期 Token、撤销 Token 六项均因对应环境变量未设置而 SKIP。Issuer 为 `https://dev-qg1cg01knc5rb7g3.us.auth0.com/`，Resource 为 `http://127.0.0.1:8081/mcp`。

本次只增加一次 Discovery/Issuer/JWKS 连通性检查证据；不构成真实 Access Token 验证。用户已明确要求暂停 Auth0 真实 Token 测试，本阶段不再要求配置或执行这些 Token 用例。Audience、Scope、过期与撤销项目保持未通过/待恢复，不得将 SKIP 计为 PASS。

**后续顺序：** 暂时跳过 Auth0 Token 负向验收，继续 EXT-02 的 Claude Code、Claude Desktop、ChatGPT 逐客户端兼容性验证。每个客户端独立记录版本/构建号、操作系统、Streamable HTTP、注册路径、授权、`tools/list`、只读 `ping` 和实际执行的负向结果。一个客户端通过不能代替其他客户端通过；未取得用户真实客户端结果前保持待验证。
