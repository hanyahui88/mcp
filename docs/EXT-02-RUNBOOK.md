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

OSS Node.js SDK 使用 Signature V4。`STORAGE_REGION` 应填写 OSS 专用地域 ID（例如 `oss-cn-guangzhou`）；代码为兼容历史 `cn-guangzhou` 配置，会在创建 SDK Client 时自动补齐 `oss-` 前缀。

| 环境变量 | 测试值 |
|---|---|
| STORAGE_PROVIDER | oss |
| STORAGE_BUCKET | zy-file2026 |
| STORAGE_REGION | oss-cn-guangzhou |
| STORAGE_ENDPOINT | oss-cn-guangzhou.aliyuncs.com |
| STORAGE_ACCESS_KEY_ID | Secret Manager 注入 |
| STORAGE_ACCESS_KEY_SECRET | Secret Manager 注入 |

presign-enabled 当前为 false，签名 URL 测试前必须在测试环境启用对应调用路径。Adapter 有效期上限为 86,400 秒；当前 604,800 秒（7 天）超过上限，测试使用 900 或 3,600 秒。public-base-url 和 legacy-path-prefix 不由 Storage Factory 自动使用。不得将 Bucket 改为公共读来绕过签名验证。

OSS 测试顺序：上传唯一对象、Head 检查大小/ETag/sha256 metadata、下载并核对 SHA-256、生成短时签名 URL 并验证匿名下载、删除本轮创建的对象并 Head 确认不存在。Smoke 将这些阶段分别记录为 `put`、`head`、`get-checksum`、`presign-create`、`presign-download`、`delete` 和 `delete-verify-head`；清理重试单独记录为 `cleanup-delete` / `cleanup-verify-head`，不会覆盖最初失败阶段。只清理当前 Run ID 对象，不执行 Bucket 级递归删除。

### OSS 最小 RAM 权限与阶段排查

专用验收 RAM 身份只授予测试 Bucket、测试对象前缀所需权限，资源范围限制为 `acs:oss:*:*:zy-file2026/ext-02-acceptance/*`：

| Smoke 阶段 | OSS 权限 | 排查方向 |
|---|---|---|
| `put` | `oss:PutObject` | Bucket/Endpoint/Region、RAM Policy Resource、AccessKey 所属身份 |
| `head` | `oss:GetObject` | Head Object 需要读取对象权限；检查对象前缀和策略匹配 |
| `get-checksum` | `oss:GetObject` | 对象读取权限、对象是否存在 |
| `presign-create` | 本地生成签名，不单独证明 OSS 授权成功 | 检查凭证格式、签名有效期参数；以实际下载结果验证权限 |
| `presign-download` | 签名 URL 对应的 `oss:GetObject` | URL 是否完整、未过期、Bucket/Endpoint 匹配；不要把 URL 粘贴到工单或日志 |
| `delete` / `cleanup-delete` | `oss:DeleteObject` | 删除权限及资源前缀；清理只针对本 Run ID |
| `delete-verify-head` / `cleanup-verify-head` | `oss:GetObject` | 删除后确认对象不存在所需的读取/Head 权限 |

如果结果为 `ACCESS_DENIED`，先根据失败的 `case` 对照上表检查对应权限，不要直接授予 Bucket 全权限、账号管理权限或开启公共读。若 `cleanup-delete` 或 `cleanup-verify-head` 失败，脚本会输出 Run ID；只检查并清理 `ext-02-acceptance/<run-id>/`，并记录清理结果。

## 3. OpenBao Transit

Web/Worker 注入 CREDENTIAL_ENCRYPTION_PROVIDER=openbao-transit、OPENBAO_ADDR、OPENBAO_TOKEN、OPENBAO_TRANSIT_MOUNT、OPENBAO_TRANSIT_KEY、OPENBAO_TIMEOUT_MS。地址必须从对应容器网络可达；生产必须 HTTPS。App Policy 只允许 Key metadata read、encrypt、decrypt、rewrap。Key 必须为 aes256-gcm96、非 derived、支持加解密、禁止删除/导出/明文备份。

验收顺序：从 Web/Worker 网络检查 /sys/health 和 Key metadata；wrap/unwrap 测试 DEK 并比较字节；改变 tenant/connection/credential/scope 后解密必须失败；无权 Token 必须被拒绝；仅在测试 Key 上使用独立 Operator Token 轮换，确认旧密文仍可解密并能 rewrap 到新版本。不要将 Operator Token 注入常规运行环境。tests/be-05-openbao-transit.test.ts 是 fake fetch 单测，不是真实 E2E。

## 4. Qwen 百炼

通过 SaaS Provider 管理端配置 qwen，并通过 Provider Credential 安全录入测试 Key。当前确认的测试配置如下：

| 项目 | 测试值 |
|---|---|
| OpenAI-compatible Base URL | https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1 |
| Model ID | qwen3.8-flash |
| API Key | 仅由 Secret Manager/Provider Credential 注入，不记录在文档中 |

不要猜测或替换已确认的 Workspace/Region endpoint，也不要将独立 Runtime 的 QWEN_API_KEY 当成 SaaS Credential 已绑定的证据。

测试正常短对话、无效 Key、错误 Model/endpoint、短 timeout 下的超时错误和 429/配额错误映射。不得故意耗尽真实账户配额。检查日志无 Key，且 Credential 回调结束后已清零的 Provider 实例不能继续认证。tests/be-08-providers.test.ts 主要是 Mock 测试，不是 Qwen 厂商 E2E。

## 5. 自动化 Smoke Script

在部署网络内执行以下命令；不要将环境变量值写入命令历史、终端回显或日志：

```bash
bun run ext02:smoke
```

脚本通过根目录 `bun run ext02:smoke` 启动，默认依次加载仓库根目录 `.env` 和 `apps/web/.env`；同名变量以 `apps/web/.env` 为准，当前 Shell 已导出的环境变量优先级最高。脚本逐项输出脱敏的 PASS/FAIL/SKIP、Run ID 和耗时：

| Provider | 必需环境变量 | 可选负向测试 |
|---|---|---|
| OpenBao | OPENBAO_ADDR、OPENBAO_TOKEN、OPENBAO_TRANSIT_KEY | OPENBAO_DENIED_TEST_TOKEN（需为预期无权读取 Transit Key 的独立测试 Token） |
| Qwen | QWEN_API_KEY | QWEN_BASE_URL、QWEN_MODEL、QWEN_TIMEOUT_MS、QWEN_INVALID_KEY_TEST=1 |
| OSS | STORAGE_PROVIDER=oss、STORAGE_BUCKET、STORAGE_REGION、STORAGE_ACCESS_KEY_ID、STORAGE_ACCESS_KEY_SECRET | STORAGE_ENDPOINT |

Qwen 默认使用已确认的 Base URL 和 Model ID：`https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`、`qwen3.8-flash`。QWEN_API_KEY 仅供该脚本直接验证 Provider Adapter；这不等于 SaaS BYOK 的 Provider Credential 已配置或已通过验证。SaaS BYOK 必须另行通过管理端录入凭证并发起真实 SaaS 请求。

OpenBao Smoke 使用随机生成的合成 Credential Context 验证 Transit 加解密与 AAD 隔离，不会创建或修改业务凭证。脚本不自动轮换 Key；轮换必须按上节流程由 Operator 单独执行。

OSS Smoke 只在 `ext-02-acceptance/<run-id>/` 下创建唯一对象，分别验证 Put、Head、Get/SHA-256、900 秒签名 URL 生成与匿名下载、Delete 和删除后 Head。每个阶段独立输出 PASS/FAIL/SKIP；错误详情仅输出安全错误分类（如 `ACCESS_DENIED`），不输出凭证或签名 URL。清理失败会追加独立的 `cleanup-delete` / `cleanup-verify-head` 结果，不覆盖原始失败。若进程被强制终止，需根据输出 Run ID 手工核对并清理该前缀，禁止清理其他 Run ID。

未配置的 Provider 显示 SKIP，不会伪装成 PASS。脚本退出码为 1 表示至少一项 FAIL；SKIP 不计为通过。Auth0 继续使用 `bun run auth01:sdk-client`，并按下一节执行授权负向场景。

## 6. Auth0

验证 Discovery issuer、JWKS、真实 Access Token 的 aud 与 MCP Resource 匹配、tools:read/tools:call Scope。正向调用 tools/list 和受控 Tool；错误 Audience、缺失 Scope、过期 Token 必须拒绝。分别记录每个客户端版本和注册方式。记录 Access Token 撤销传播语义，不得把 Logout 等同于 JWT 即时撤销。标准 SDK 测试入口为 bun run auth01:sdk-client；环境变量以 scripts/auth01/standard-sdk-client.ts 实现为准。历史正向记录见 docs/AUTH-01-PROVIDER-EVALUATION.md。

## 7. 结果与清理

在 docs/EXT-02-PROVIDER-ACCEPTANCE.md 更新逐项状态、时间、脱敏响应、证据位置和清理结果。只保留非秘密证据；删除本 Run ID 创建的 OSS 对象，或记录保留原因。恢复临时 timeout/presign 配置并撤销临时负向测试凭证。没有真实证据的项目保持待验证。
