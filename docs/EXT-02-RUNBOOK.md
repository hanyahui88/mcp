# EXT-02 Provider 真实联调 Runbook

本手册用于在部署环境验证 Auth0、本地 OpenBao Transit、Qwen 和阿里云 OSS。所有秘密必须通过 Secret Manager 注入，不得写入仓库、聊天或日志。

## 1. 安全准备

- 使用专用测试租户、用户和凭证。
- 确认 Web/Worker 容器可访问本地 OpenBao；容器内 localhost 不一定指向宿主机。
- OpenBao App Token 与 Operator Token 分离；Operator Token 仅在测试 Key 轮换时使用。
- Qwen 使用专用测试 Key、真实 Workspace Base URL 和已开通模型。
- OSS 仅使用测试 Bucket zy-file2026，所有对象放在 ext-02-acceptance/<run-id>/ 前缀。
- OSS RAM 权限限制在测试前缀，不授予账号管理权限。
- 禁止 set -x、env、printenv 或输出任何 Secret。

## 2. OSS 配置映射

SaaS Storage Factory 读取以下环境变量，而不是用户 YAML 中的 OSS_*：

| 环境变量 | 测试值 |
|---|---|
| STORAGE_PROVIDER | oss |
| STORAGE_BUCKET | zy-file2026 |
| STORAGE_REGION | cn-guangzhou |
| STORAGE_ENDPOINT | oss-cn-guangzhou.aliyuncs.com |
| STORAGE_ACCESS_KEY_ID | Secret Manager 注入 |
| STORAGE_ACCESS_KEY_SECRET | Secret Manager 注入 |

presign-enabled 当前为 false，签名 URL 测试前必须在测试环境启用对应调用路径。Adapter 有效期上限为 86,400 秒；当前 604,800 秒（7 天）超过上限，测试使用 900 或 3,600 秒。public-base-url 和 legacy-path-prefix 不由 Storage Factory 自动使用。不得将 Bucket 改为公共读来绕过签名验证。

OSS 测试顺序：上传唯一对象、Head 检查大小/ETag/sha256 metadata、下载并核对 SHA-256、生成短时签名 URL 并验证匿名下载与过期拒绝、用受限 RAM 子账号验证权限拒绝、删除本轮创建的对象并 Head 确认不存在。只清理当前 Run ID 对象，不执行 Bucket 级递归删除。

## 3. OpenBao Transit

Web/Worker 注入 CREDENTIAL_ENCRYPTION_PROVIDER=openbao-transit、OPENBAO_ADDR、OPENBAO_TOKEN、OPENBAO_TRANSIT_MOUNT、OPENBAO_TRANSIT_KEY、OPENBAO_TIMEOUT_MS。地址必须从对应容器网络可达；生产必须 HTTPS。App Policy 只允许 Key metadata read、encrypt、decrypt、rewrap。Key 必须为 aes256-gcm96、非 derived、支持加解密、禁止删除/导出/明文备份。

验收顺序：从 Web/Worker 网络检查 /sys/health 和 Key metadata；wrap/unwrap 测试 DEK 并比较字节；改变 tenant/connection/credential/scope 后解密必须失败；无权 Token 必须被拒绝；仅在测试 Key 上使用独立 Operator Token 轮换，确认旧密文仍可解密并能 rewrap 到新版本。不要将 Operator Token 注入常规运行环境。tests/be-05-openbao-transit.test.ts 是 fake fetch 单测，不是真实 E2E。

## 4. Qwen 百炼

通过 SaaS Provider 管理端配置 qwen，并通过 Provider Credential 安全录入测试 Key。当前确认的测试配置如下：\n\n| 项目 | 测试值 |\n|---|---|\n| OpenAI-compatible Base URL | https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1 |\n| Model ID | qwen3.8-flash |\n| API Key | 仅由 Secret Manager/Provider Credential 注入，不记录在文档中 |\n\n不要猜测或替换已确认的 Workspace/Region endpoint，也不要将独立 Runtime 的 QWEN_API_KEY 当成 SaaS Credential 已绑定的证据。

测试正常短对话、无效 Key、错误 Model/endpoint、短 timeout 下的超时错误和 429/配额错误映射。不得故意耗尽真实账户配额。检查日志无 Key，且 Credential 回调结束后已清零的 Provider 实例不能继续认证。tests/be-08-providers.test.ts 主要是 Mock 测试，不是 Qwen 厂商 E2E。

## 5. Auth0

验证 Discovery issuer、JWKS、真实 Access Token 的 aud 与 MCP Resource 匹配、tools:read/tools:call Scope。正向调用 tools/list 和受控 Tool；错误 Audience、缺失 Scope、过期 Token 必须拒绝。分别记录每个客户端版本和注册方式。记录 Access Token 撤销传播语义，不得把 Logout 等同于 JWT 即时撤销。标准 SDK 测试入口为 bun run auth01:sdk-client；环境变量以 scripts/auth01/standard-sdk-client.ts 实现为准。历史正向记录见 docs/AUTH-01-PROVIDER-EVALUATION.md。

## 6. 结果与清理

在 docs/EXT-02-PROVIDER-ACCEPTANCE.md 更新逐项状态、时间、脱敏响应、证据位置和清理结果。只保留非秘密证据；删除本 Run ID 创建的 OSS 对象，或记录保留原因。恢复临时 timeout/presign 配置并撤销临时负向测试凭证。没有真实证据的项目保持待验证。
