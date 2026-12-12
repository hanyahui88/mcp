# ADR-010：共享模型 Provider 适配器与 BYOK Runtime 边界

> 决策编号：ADR-010
>
> 创建日期：2026-12-11
>
> 决策状态：已接受
>
> 决策人：项目维护者（BE-08 实现评审）

---

## 1. 背景与问题

现有 Qwen、DeepSeek、Claude、OpenAI-compatible 适配器位于根目录 `src/providers`，只支持环境变量注入 Key；BE-05 已完成 Provider 配置和 BYOK 密文存储，但 Runtime 仍无法按租户/用户解析 Key。若 Web Runtime 复制一份适配器，会出现协议行为漂移，也难以保证“个人 Key 失效不回退共享 Key”。

## 2. 决策目标与约束

### 2.1 决策目标

- Web Runtime 与旧 Runtime 共用同一套 Provider 协议实现。
- Runtime 只通过可信 `TenantContext` 获取短时 Key，不接触数据库密文。
- 显式声明各 Provider 能力差异，不宣称完全一致。

### 2.2 约束条件

| 约束 | 说明 |
|---|---|
| 技术约束 | 不引入新的模型 SDK；沿用 Node fetch/AbortSignal |
| 业务约束 | 个人 Key 失效不得回退共享 Key |
| 兼容性约束 | 保留 `src/providers/*` 导入路径和现有 Provider 测试 |

## 3. 候选方案

### 方案 A：Web 内复制适配器

实现快，但两套协议实现会漂移，流式/工具调用修复需要改两处。

### 方案 B：共享适配器目录 + 旧路径封装（最终选择）

将适配器移动到 `adapters/model-providers`，根目录 `src/providers/*` 只做 re-export；Web 模块依赖共享 dist。

优点：单一协议实现、保持旧路径、构建边界清晰。缺点：新增一个构建步骤。

## 4. 决策结果

<badge>已接受</badge>

**最终选择：** 方案 B。

**决策内容：**

1. `adapters/model-providers` 保存 Qwen/DeepSeek/Claude/OpenAI-compatible 适配器与共享类型；根目录文件只 re-export。
2. `apps/web/src/modules/providers` 负责配置校验、能力声明、运行时工厂和 BYOK 解析入口。
3. `ProviderRuntimeService` 通过 `ProviderCredentialReader` 获取短时 Key；`ProviderCredentialService` 新增基于 `TenantContext` 的解析方法，个人 Key 失效时 fail-closed。
4. `ProviderCredentialValidator` 使用一次最小模型请求验证 Key，不发送业务数据。
5. 能力声明：streaming/toolCalling/jsonSchemaTools/cancellation 为 true；tokenUsage 当前为 false（适配器尚未暴露用量）。
6. BYOK Key 在 Runtime 中以 Buffer 引用传递，Provider 适配器不持有长期 JavaScript 字符串；只在发起 HTTP 请求时创建 Header 字符串。CredentialService 在作用域回调结束后（无论成功或异常）清零 Buffer；保留在作用域外的 Provider 实例因 Buffer 已清零而无法继续认证。

## 5. 决策理由

- 安全性：Key 只经过受信任服务端和回调，不进入 Tool 参数、日志或 MCP Server。
- 可维护性：协议转换、SSE 解析和工具调用配对只维护一份。
- 兼容性：旧测试、旧导入路径和 Runtime 行为不变。

## 6. 决策影响

- 正面：Web 与旧 Runtime 行为一致；BYOK 解析规则集中。
- 负面：新增 `build:model-providers` 构建步骤。
- 技术债务：Token 用量尚未暴露；平台级 Provider 配置不在本任务范围。
- 后续影响：BE-08 的 Runtime 入口应使用 `ProviderRuntimeService`，不得直接读取环境变量或密文。

## 7. 实施要求

| 编号 | 实施事项 | 负责人 / 模块 | 状态 |
|---|---|---|---|
| I-001 | 共享适配器与旧路径封装 | `adapters/model-providers`、`src/providers` | 已完成 |
| I-002 | Provider 配置、能力声明与运行时工厂 | `apps/web/src/modules/providers` | 已完成 |
| I-003 | 基于 TenantContext 的 BYOK 解析 | ProviderCredentialService | 已完成 |
| I-004 | 组合根接线 | `apps/web/src/server/identity.ts` | 已完成 |
| I-005 | BYOK Buffer 生命周期与回调外 Provider 失效保护 | Provider Runtime / shared adapters | 已完成（PR #54） |

## 8. 验证方式

- [x] 原有 Provider 单元测试全部通过。
- [x] 配置校验、能力声明、适配器工厂和 Key 不回显测试通过。
- [x] 个人 Key 失效错误可向上传播且不回退。
- [x] OpenAI-compatible 与 Claude 测试验证凭证 Buffer 在回调后清零，保留的 Provider 实例不能继续认证。
- [x] Required CI Gate Run #48975698895 通过。

## 9. 相关文档与决策

- SPEC.md 第十章、17.4。
- TECHNICAL-DESIGN.md 7.1、8.3。
- ADR-003（凭证隔离与 BYOK 回退）。

## 10. 决策变更记录

| 日期 | 变更内容 | 原因 |
|---|---|---|
| 2026-12-11 | 创建 ADR | BE-08 统一 Provider 适配器与 Runtime 边界 |
| 2026-12-12 | 补充 BYOK Buffer 生命周期约束 | PR #54 修复作用域外 Provider 实例保留 Key 的问题 |

## 11. 后续复审

**触发条件：** 需要接入新 Provider、暴露 Token 用量或支持平台级 Provider 配置时。
**复审结论：** 待确认。