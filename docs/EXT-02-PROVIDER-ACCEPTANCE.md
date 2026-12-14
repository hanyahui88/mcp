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
- 本轮需补验 Discovery/Issuer/JWKS、Audience、Scope、错误 Token 拒绝、撤销/过期语义，以及 Claude Code、Claude Desktop、ChatGPT（如纳入本次实际部署客户端）的逐客户端结果。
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
- OpenBao：健康与 Key metadata、合成凭证加解密、AAD 不匹配拒绝；可选使用独立受限 Token 验证权限拒绝。
- Qwen：使用已确认的 Base URL/Model 发起真实 Chat Completion；可选验证无效 Key 返回 HTTP 401/403。
- OSS：在本 Run ID 前缀内上传、Head、下载、SHA-256、900 秒签名 URL 下载和删除后不存在检查。
- Auth0 不由该脚本覆盖，继续使用 `bun run auth01:sdk-client` 及本 Runbook 中的负向授权用例。

脚本的 PASS 仅证明相应 Adapter 级 Smoke 用例在执行环境成功；不等于 SaaS Provider Credential/BYOK 管理链路、应用级 presign 开关、Auth0 完整授权矩阵或轮换流程已通过。未配置项为 SKIP，不能计作通过。所有矩阵项目仍以真实证据为准。

## 3. 验收矩阵

状态定义：待验证、通过、失败、不适用。只有附带可复核真实证据才可改为“通过”。

| Provider | 验收项 | 当前状态 | 证据/备注 |
|---|---|---|---|
| Auth0 | Discovery、Issuer、JWKS 连通性与签名验证 | 待验证 | 历史 SDK 正向联调不覆盖本轮全部检查 |
| Auth0 | MCP Resource Audience 与 Scope 正向/负向 | 部分已有自动化覆盖，真实部署待验证 | 记录错误 Audience、缺失 Scope 的拒绝结果 |
| Auth0 | Token 过期、撤销和传播语义 | 待验证 | 不预设 JWT 即时撤销 |
| Auth0 | 标准 MCP SDK Client 正向授权 | 已有历史正向记录 | 详见 AUTH-01 评估文档；需核对本次部署基线 |
| Auth0 | 其他目标客户端兼容性 | 待验证 | 每个客户端独立记录版本和证据 |
| OpenBao | 本地服务健康、未封印、Key metadata | 待验证 | 从 Web/Worker 网络执行 |
| OpenBao | App Token encrypt/decrypt/rewrap | 待验证 | 必须真实调用本地 Transit |
| OpenBao | 错误权限被拒绝 | 待验证 | 使用单独的受限测试 Token，不修改 App Policy 放宽权限 |
| OpenBao | 轮换后旧密文仍可解密、rewrap 到新版本 | 待验证 | 仅在测试 Key 上执行；operator Token 单独注入 |
| Qwen | 正常 Chat Completion | 待验证 | 使用真实百炼测试 Key、Model、Workspace Base URL |
| Qwen | 无效 Key / 错误 Model / 错误 endpoint | 待验证 | 记录脱敏状态码和稳定错误语义 |
| Qwen | 超时、限流/配额响应 | 待验证 | 超时可使用短 timeout；不得主动耗尽配额 |
| OSS | 上传、Head、下载及 SHA-256 一致 | 待验证 | 仅使用测试前缀对象 |
| OSS | 签名 URL 下载与过期拒绝 | 待验证 | 使用 1–3,600 秒有效期；当前配置关闭 presign |
| OSS | 删除当前 Run 创建的对象 | 待验证 | 删除后 Head 应返回不存在 |
| OSS | 无权限请求被拒绝 | 待验证 | 使用单独的受限 RAM 子账号/策略 |
| OSS | Bucket/Region/Endpoint 错误处理 | 待验证 | 使用无效测试配置，不更改真实 Bucket |

## 4. 完成标准

- Auth0、OpenBao、Qwen、OSS 的启用能力均有真实部署证据。
- 正向与负向权限/配置用例均完成；每个 Provider 的已知能力限制和运维配置已记录。
- OSS 测试对象已清理，或保留清单明确记录对象、原因和负责人。
- 不存在凭证泄露；测试日志已检查。
- 失败项有明确责任边界、复现条件和后续处理，不得将“配置成功”写成“端到端通过”。
- docs/DEVELOPMENT-PLAN.md 只有在证据齐全后才能将 EXT-02 标记为已完成并通过验收。

## 5. 证据记录模板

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
