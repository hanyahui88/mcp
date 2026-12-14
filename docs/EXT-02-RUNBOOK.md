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

presign-enabled 当前为 false，签名 URL 验收需确认实际业务调用路径已启用；本 Runbook 的 Adapter Smoke 直接调用签名接口，不会修改 Bucket 公共访问属性。Adapter 有效期上限为 86,400 秒；正常下载使用 900 秒，过期拒绝测试使用 1 秒签名并等待 2.5 秒后匿名下载，预期 HTTP 403。当前 604,800 秒（7 天）超过 Adapter 上限。public-base-url 和 legacy-path-prefix 不由 Storage Factory 自动使用。不得将 Bucket 改为公共读来绕过签名验证。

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

受限 RAM 拒绝测试需要另建一个 RAM 用户/角色和 AccessKey，配置到 `STORAGE_DENIED_ACCESS_KEY_ID`、`STORAGE_DENIED_ACCESS_KEY_SECRET`。该身份必须对同一测试 Bucket 的 `ext-02-acceptance/*` 前缀显式拒绝 `oss:GetObject`，不得使用主测试 AccessKey。Smoke 使用它对本 Run 已上传对象执行 Head，预期得到 AccessDenied / HTTP 403；没有配置受限 AccessKey 时该项显示 SKIP。

示例 RAM Policy（只展示拒绝规则，需按账户策略管理规范与该身份的其他最小权限策略组合）：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Deny",
      "Action": ["oss:GetObject"],
      "Resource": ["acs:oss:*:*:zy-file2026/ext-02-acceptance/*"]
    }
  ]
}
```

如果结果为 `ACCESS_DENIED`，先根据失败的 `case` 对照上表检查对应权限，不要直接授予 Bucket 全权限、账号管理权限或开启公共读。若 `cleanup-delete` 或 `cleanup-verify-head` 失败，脚本会输出 Run ID；只检查并清理 `ext-02-acceptance/<run-id>/`，并记录清理结果。

## 3. OpenBao Transit

Web/Worker 注入 CREDENTIAL_ENCRYPTION_PROVIDER=openbao-transit、OPENBAO_ADDR、OPENBAO_TOKEN、OPENBAO_TRANSIT_MOUNT、OPENBAO_TRANSIT_KEY、OPENBAO_TIMEOUT_MS。地址必须从对应容器网络可达；生产必须 HTTPS。App Policy 只允许 Key metadata read、encrypt、decrypt、rewrap。Key 必须为 aes256-gcm96、非 derived、支持加解密、禁止删除/导出/明文备份。

验收顺序：从 Web/Worker 网络检查 /sys/health 和 Key metadata；wrap/unwrap 测试 DEK 并比较字节；改变 tenant/connection/credential/scope 后解密必须失败；无权 Token 必须被拒绝。

### OpenBao Key Rotation / Rewrap 专项测试

严禁轮换当前业务凭证使用的 `OPENBAO_TRANSIT_KEY`。必须先创建一个独立、专供 EXT-02 使用的 Transit Key（建议命名 `ext02-rotation-test`），并创建两种独立身份：

1. Rotation App Token：仅允许该测试 Key 的 metadata read、encrypt、decrypt、rewrap。
2. Rotation Operator Token：仅允许该测试 Key 的 metadata read 和 rotate；不得用于 Web/Worker 常规运行。

示例（将 `transit` 替换为实际 mount；在 OpenBao 管理终端执行）：

```bash
bao write -f transit/keys/ext02-rotation-test \
  type=aes256-gcm96 \
  derived=false \
  exportable=false \
  allow_plaintext_backup=false \
  deletion_allowed=false
```

Rotation App Policy（`ext02-rotation-app.hcl`）：

```hcl
path "transit/keys/ext02-rotation-test" {
  capabilities = ["read"]
}
path "transit/encrypt/ext02-rotation-test" {
  capabilities = ["update"]
}
path "transit/decrypt/ext02-rotation-test" {
  capabilities = ["update"]
}
path "transit/rewrap/ext02-rotation-test" {
  capabilities = ["update"]
}
```

Rotation Operator Policy（`ext02-rotation-operator.hcl`）：

```hcl
path "transit/keys/ext02-rotation-test" {
  capabilities = ["read"]
}
path "transit/keys/ext02-rotation-test/rotate" {
  capabilities = ["update"]
}
```

创建 Policy 和短期 Token 时使用独立策略，不继承 default policy：

```bash
bao policy write ext02-rotation-app ext02-rotation-app.hcl
bao policy write ext02-rotation-operator ext02-rotation-operator.hcl

bao token create -policy=ext02-rotation-app -no-default-policy -ttl=30m -renewable=false
bao token create -policy=ext02-rotation-operator -no-default-policy -ttl=10m -renewable=false
```

将两条 Token 分别安全注入以下环境变量；不要把 Token 内容发给 ChatGPT：

- `OPENBAO_ROTATION_TEST_KEY=ext02-rotation-test`
- `OPENBAO_ROTATION_TEST_APP_TOKEN`
- `OPENBAO_ROTATION_TEST_OPERATOR_TOKEN`

脚本会检查测试 Key 与业务 Key 不同，然后执行：旧版本 wrap/unwrap → Operator rotate → 轮换后旧密文仍可解密 → Transit rewrap → 新版本密文可解密。每次成功执行都会让专用测试 Key 的版本号递增；由于测试 Key 设置为不可删除，应保留该 Key 供后续验收复用。测试结束后撤销两条临时 Token 并删除临时 Policy，不删除/轮换业务 Key。

Operator Token 不得注入常规 Web/Worker 运行时。tests/be-05-openbao-transit.test.ts 是 fake fetch 单测，不是真实 E2E。

## 4. Qwen 百炼

通过 SaaS Provider 管理端配置 qwen，并通过 Provider Credential 安全录入测试 Key。当前确认的测试配置如下：

| 项目 | 测试值 |
|---|---|
| OpenAI-compatible Base URL | https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1 |
| Model ID | qwen3.8-flash |
| API Key | 仅由 Secret Manager/Provider Credential 注入，不记录在文档中 |

不要猜测或替换已确认的 Workspace/Region endpoint，也不要将独立 Runtime 的 QWEN_API_KEY 当成 SaaS Credential 已绑定的证据。

测试正常短对话、无效 Key、错误 Model/endpoint、短 timeout 下的超时错误和 429/配额错误映射。不得故意耗尽真实账户配额。

Smoke 可选负向测试开关（均设置为 `1` 才执行）：

- `QWEN_INVALID_KEY_TEST=1`：使用脚本内置的无效测试 Key，预期 HTTP 401/403。
- `QWEN_INVALID_MODEL_TEST=1`：使用随机虚构 Model ID，预期 HTTP 400/404/422。
- `QWEN_INVALID_ENDPOINT_TEST=1`：请求同一 Base URL 下的虚构 API 路径，预期 HTTP 400/404/405。
- `QWEN_TIMEOUT_TEST=1`：对真实 Qwen endpoint 使用 1ms 请求超时，预期捕获 Timeout/Abort。该用例只验证客户端超时取消，不模拟供应商 429 或配额耗尽。

这些用例需要保留正常的 `QWEN_API_KEY`、Base URL 和 Model 配置；不要用错误配置覆盖正常正向测试所需的环境变量。检查日志无 Key，且 Credential 回调结束后已清零的 Provider 实例不能继续认证。tests/be-08-providers.test.ts 主要是 Mock 测试，不是 Qwen 厂商 E2E。

## 5. 自动化 Smoke Script

在部署网络内执行以下命令；不要将环境变量值写入命令历史、终端回显或日志：

```bash
bun run ext02:smoke
```

脚本通过根目录 `bun run ext02:smoke` 启动，实际命令依次加载仓库根目录 `.env.local` 和 `apps/web/.env.local`；同名变量以 Node.js 多文件加载规则处理，当前 Shell 已导出的环境变量优先级最高。终端出现 `.env.local not found` 只表示该文件不存在，不代表从 Shell 或其他配置来源注入的变量缺失。脚本逐项输出脱敏的 PASS/FAIL/SKIP、Run ID 和耗时：

| Provider | 必需环境变量 | 可选负向测试 |
|---|---|---|
| OpenBao | OPENBAO_ADDR、OPENBAO_TOKEN、OPENBAO_TRANSIT_KEY | OPENBAO_DENIED_TEST_TOKEN；OPENBAO_ROTATION_TEST_KEY、OPENBAO_ROTATION_TEST_APP_TOKEN、OPENBAO_ROTATION_TEST_OPERATOR_TOKEN（专用测试 Key 和分离权限 Token） |
| Qwen | QWEN_API_KEY | QWEN_BASE_URL、QWEN_MODEL、QWEN_TIMEOUT_MS、QWEN_INVALID_KEY_TEST=1、QWEN_INVALID_MODEL_TEST=1、QWEN_INVALID_ENDPOINT_TEST=1、QWEN_TIMEOUT_TEST=1 |
| OSS | STORAGE_PROVIDER=oss、STORAGE_BUCKET、STORAGE_REGION、STORAGE_ACCESS_KEY_ID、STORAGE_ACCESS_KEY_SECRET | STORAGE_ENDPOINT、STORAGE_DENIED_ACCESS_KEY_ID、STORAGE_DENIED_ACCESS_KEY_SECRET（独立受限 RAM AccessKey） |

Qwen 默认使用已确认的 Base URL 和 Model ID：`https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`、`qwen3.8-flash`。QWEN_API_KEY 仅供该脚本直接验证 Provider Adapter；这不等于 SaaS BYOK 的 Provider Credential 已配置或已通过验证。SaaS BYOK 必须另行通过管理端录入凭证并发起真实 SaaS 请求。

OpenBao Smoke 使用随机生成的合成 Credential Context 验证 Transit 加解密与 AAD 隔离，不会创建或修改业务凭证。脚本不自动轮换 Key；轮换必须按上节流程由 Operator 单独执行。

OSS Smoke 只在 `ext-02-acceptance/<run-id>/` 下创建唯一对象，分别验证 Put、Head、Get/SHA-256、900 秒签名 URL 生成与匿名下载、Delete 和删除后 Head。每个阶段独立输出 PASS/FAIL/SKIP；错误详情仅输出安全错误分类（如 `ACCESS_DENIED`），不输出凭证或签名 URL。清理失败会追加独立的 `cleanup-delete` / `cleanup-verify-head` 结果，不覆盖原始失败。若进程被强制终止，需根据输出 Run ID 手工核对并清理该前缀，禁止清理其他 Run ID。

未配置的 Provider 显示 SKIP，不会伪装成 PASS。脚本退出码为 1 表示至少一项 FAIL；SKIP 不计为通过。Auth0 正向授权继续使用 `bun run auth01:sdk-client`（交互式浏览器授权）。真实租户 Discovery/JWKS 和负向 Resource Server 用例使用：

```bash
bun run auth01:negative
```

该命令加载根目录 `.env` 和 `.env.local`，必需配置 `MCP_AUTH_ISSUER_URL`、`MCP_AUTH_RESOURCE_URL`。可选测试 Token 通过环境变量注入：`MCP_AUTH_VALID_ACCESS_TOKEN`、`MCP_AUTH_WRONG_AUDIENCE_TOKEN`、`MCP_AUTH_MISSING_READ_SCOPE_TOKEN`、`MCP_AUTH_MISSING_CALL_SCOPE_TOKEN`、`MCP_AUTH_EXPIRED_TOKEN`、`MCP_AUTH_REVOKED_ACCESS_TOKEN`。所有 Token 都必须来自独立 Auth0 测试租户，禁止放入仓库或输出到日志。

Token 准备要求：

- Wrong Audience：同一 Issuer 签发，但 Audience 指向另一个测试 API。
- Missing Read Scope：Audience 正确，含 `tools:call`，不含 `tools:read`。
- Missing Call Scope：Audience 正确，含 `tools:read`，不含 `tools:call`。
- Expired：Audience 正确，且 `exp` 至少早于当前时间 61 秒（Resource Server 允许 60 秒时钟偏差）。
- Revoked：先取得未过期 Access Token 和对应 Refresh Token，再通过 Auth0 撤销 Refresh Token，将撤销后的原 Access Token 配置为 `MCP_AUTH_REVOKED_ACCESS_TOKEN`。脚本会把仍可访问的自包含 JWT 记录为 `KNOWN_LIMITATION`，不伪装为通过即时撤销。

负向请求预期：错误 Audience / 过期 Token → HTTP 401；缺失 Scope → HTTP 403。可选的有效 Access Token 应能成功执行 `tools/list`。脚本不会创建或撤销 Auth0 Token，也不会打印 Token。

## 6. Auth0

验证 Discovery issuer、JWKS、真实 Access Token 的 aud 与 MCP Resource 匹配、tools:read/tools:call Scope。正向调用 tools/list 和受控 Tool；错误 Audience、缺失 Scope、过期 Token 必须拒绝。分别记录每个客户端版本和注册方式。记录 Access Token 撤销传播语义，不得把 Logout 等同于 JWT 即时撤销。标准 SDK 测试入口为 bun run auth01:sdk-client；环境变量以 scripts/auth01/standard-sdk-client.ts 实现为准。历史正向记录见 docs/AUTH-01-PROVIDER-EVALUATION.md。

### Auth0 客户端兼容性人工验收

必须分别在 Claude Code、Claude Desktop、ChatGPT 和标准 MCP SDK Client 记录版本、MCP Server URL、注册方式（CIMD/管理员预注册）、授权结果、`tools/list`、只读 `ping` 调用和错误授权结果。一个客户端通过不能代替其他客户端通过。标准 SDK 历史正向结果见 `docs/AUTH-01-PROVIDER-EVALUATION.md`，不自动代表当前版本复测通过。

## 7. 结果与清理

在 docs/EXT-02-PROVIDER-ACCEPTANCE.md 更新逐项状态、时间、脱敏响应、证据位置和清理结果。只保留非秘密证据；删除本 Run ID 创建的 OSS 对象，或记录保留原因。恢复临时 timeout/presign 配置并撤销临时负向测试凭证。没有真实证据的项目保持待验证。
