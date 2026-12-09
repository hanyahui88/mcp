# ADR-003：业务凭证与 BYOK 模型凭证隔离

- 状态：Accepted
- 日期：2026-12-09
- 关联：SPEC V2.7、DATABASE-DESIGN V2.7

## 背景

平台同时管理目标业务系统 Token 和模型 Provider API Key。两类凭证用途、读取主体和执行位置不同，必须隔离。用户确认 BYOK 个人 Key 优先，租户共享 Key 可选回退。

## 决策

### 业务系统凭证

继续遵循 SPEC 的 user_first：

- 当前用户有效个人凭证优先。
- 只有个人凭证不存在且 BusinessConnection 明确允许 user_then_tenant_shared 时才回退租户共享凭证。
- 个人凭证 expired、invalid、revoked 或验证失败时禁止回退。
- 默认 user_only。
- 本阶段不实现 Service Account。
- 业务 Token 只在 Connector 可信执行路径短暂解密。

### 模型 Provider 凭证

- 用户个人 Provider Key 优先。
- 个人 Key 不存在，且租户显式启用 tenant_shared_if_personal_absent 时，才可使用租户共享 Key。
- 个人 Key 已过期、撤销、无效或验证失败时，不允许静默回退。
- 个人 Key 与共享 Key 按 scope 隔离管理，owner_user_id 约束必须一致。
- Runtime 只通过 ProviderCredentialResolver 获取短时执行凭证句柄。
- MCP Server 不读取模型 API Key；Runtime 不读取业务 Token。

### 加密

业务 Token 和 Provider Key 使用 KMS + 信封加密。AAD 绑定租户、凭证 ID、scope、用途和密钥版本。普通接口只返回脱敏摘要和状态，不返回密文或明文。

## 备选方案

### 只允许租户级模型 Key
更易管理，但不满足个人 BYOK 归属诉求。

### 个人 Key 无效时静默回退共享 Key
可能提高可用性，但会隐藏个人 Key 故障、造成意外共享额度消耗和审计混淆，因此拒绝。

## 后果

管理端必须区分个人和共享 Provider 凭证、回退策略和实际使用 scope。模型用量记录包含 credential_scope，但不记录 Key。
