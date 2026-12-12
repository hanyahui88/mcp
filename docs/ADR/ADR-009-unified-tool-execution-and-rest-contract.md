# ADR-009：统一 Tool 执行服务与可配置 REST 执行契约

> Architecture Decision Record（架构决策记录）
>
> 决策编号：ADR-009
>
> 创建日期：2026-12-11
>
> 决策状态：已接受
>
> 决策人：项目维护者（BE-07 实现评审）

---

## 1. 背景与问题

BE-06 已完成 Tool Registry、不可变版本快照和发布历史，但系统中尚无可执行入口。MCP Server、Web Runtime 和 Worker 如果各自实现工具调用，会重复实现授权、凭证解析、SSRF 防护、结果脱敏和审计，并可能出现授权绕过或凭证泄漏。

`tool_versions.execution_config` 与 `response_mapping` 目前是 JSONB，没有明确的可执行语义。需要在不引入额外工作流引擎的前提下，确定 REST Tool 的参数映射、响应映射、确认策略、幂等策略和错误语义，才能保证所有入口行为一致。

---

## 2. 决策目标与约束

### 2.1 决策目标

- 所有入口复用同一个 `ToolExecutionService` 应用服务。
- REST Tool 只依赖可信 Tool/Connection 配置执行，模型只能提交业务参数。
- 高风险工具缺少用户确认时必须默认拒绝。
- 上游 401/403、限流、超时和业务错误保留稳定语义。
- 结果脱敏后返回，审计不记录业务参数、凭证或上游正文。

### 2.2 约束条件

| 约束 | 说明 |
|---|---|
| 技术约束 | 外部请求必须经过 SEC-01 Connector；不新增 HTTP 客户端或 JSON Schema 依赖 |
| 业务约束 | 可发现不代表可执行；Draft 不得向调用方暴露存在性 |
| 成本约束 | 不引入独立执行引擎或消息驱动执行 |
| 时间约束 | BE-07 阶段只实现 REST Tool；OpenAPI/Adapter 分别在 BE-09 与后续任务接入 |
| 兼容性约束 | 保持 BE-05 凭证回退规则和 BE-06 版本快照不可变 |

---

## 3. 候选方案

### 方案 A：各入口分别实现工具执行

**方案说明：**

MCP Server、Runtime 和 Worker 各自实现授权、参数校验、凭证解析和 Connector 调用。

**优点：**

- 各入口可按自身场景定制。
- 初期改动分散，单点风险较小。

**缺点：**

- 授权、凭证和 SSRF 逻辑重复，难以保证一致。
- 任一路径遗漏校验即可绕过平台安全边界。
- 审计字段和错误码难以统一。

**风险：**

凭证泄漏、跨租户访问和审计缺失风险高，违背 BE-07 的统一入口目标。

### 方案 B：统一应用服务 + 可配置 REST 执行引擎（最终选择）

**方案说明：**

在 `apps/web/src/modules/tools/execution` 实现唯一 `ToolExecutionService`，由它依次完成上下文有效期、成员复核、已发布版本校验、参数 Schema、确认策略、连接状态、凭证解析、Connector 调用、结果脱敏和审计。REST 请求由配置驱动，不写业务代码。

**优点：**

- 授权、凭证、网络和审计边界只实现一次。
- MCP/Runtime/Worker 复用同一端口，行为可测试。
- 配置驱动 REST Tool，符合 SPEC 6.3 的目标。

**缺点：**

- 执行配置成为稳定契约，需要严格校验和版本管理。
- 新增配置能力需要同步扩展执行引擎。

**风险：**

执行配置校验不严会放大配置错误；通过严格白名单、部署上限和 fail-fast 缓解。

---

## 4. 决策结果

<badge>已接受</badge>

**最终选择：**

方案 B。

**决策内容：**

1. Tool 名称为 `namespace.externalName`，只在第一个点处切分；namespace 必须匹配 Registry 规则。
2. `execution_config` 只允许 `connectionId`、`method`、`path`、`timeoutMs`、`maxResponseBytes`、`contentType`。方法仅允许 `GET/HEAD/POST/PUT/PATCH/DELETE`；`contentType` 仅允许 `application/json` 与 `application/x-www-form-urlencoded`。
3. `path` 使用 `{name}` 占位符消费同名参数。GET/HEAD/DELETE 的剩余参数进入 Query；POST/PUT/PATCH 的剩余参数进入 JSON 或表单 Body。路径参数拒绝斜杠、反斜杠、控制字符和对象值。
4. `response_mapping` 支持 `bodyFormat`（`auto/json/text`）、`path`（点分字段路径）和 `sensitiveFields`（额外脱敏字段名），未知字段拒绝。默认按字段名屏蔽 token/password/credential 等敏感字段，并丢弃原型污染键。
5. `confirmation_policy` 支持 `required`；`risk_level=high` 始终要求确认。默认 `DenyAllConfirmationVerifier`，只有能验证服务端确认记录的入口才能注入更强实现；`confirmationId` 只是确认记录引用，不能由模型自行签发。
6. `idempotency_policy` 支持 `enabled`。写方法（POST/PUT/PATCH/DELETE）启用时必须提供幂等键，并以 `idempotency-key` 受控 Header 传递；GET/HEAD 忽略。
7. Tool/Connection 只能收紧部署层 Connector 的超时和响应大小上限，不能放宽。
8. 上游 401/403/429/5xx 映射为稳定错误码；不返回上游正文、响应 Header、SQL、堆栈或凭证。
9. 执行审计只记录 toolId、版本、连接、结果、错误码、耗时和确认状态，不记录业务参数、密钥或上游正文。审计写入失败不回滚已发生的上游副作用，通过告警暴露。

---

## 5. 决策理由

- **业务适配性**：配置驱动 REST Tool 覆盖 SPEC 6.3 的接入方式，无需为普通 REST API 写代码。
- **技术可行性**：复用现有 Connector、凭证服务、Tool Repository 和 Audit Repository，不新增依赖。
- **安全性**：身份、连接、Base URL 和认证 Header 全部来自服务端配置；参数白名单和未知字段拒绝降低注入风险。
- **性能**：执行前一次 Tool/Connection 查询、一次凭证查询；外部调用不放在数据库事务内。
- **可维护性**：参数映射、响应映射和错误码集中在一个模块，MCP/Runtime/Worker 不重复实现。
- **扩展能力**：OpenAPI 导入（BE-09）和 Adapter 只需生成相同的版本快照或实现同一执行端口。
- **开发与运维成本**：配置结构显式且可测试，避免引入独立工作流引擎。
- **与现有架构的兼容性**：保持 BE-05 凭证 fail-closed 和 BE-06 版本不可变规则。

---

## 6. 决策影响

### 6.1 正面影响

- MCP、Runtime 和 Worker 使用同一授权与凭证路径。
- 普通 REST Tool 可通过发布版本快照直接执行。
- 高风险工具默认拒绝，确认能力成为显式依赖。
- 错误码和审计字段稳定，便于 API/MCP 入口映射。

### 6.2 负面影响

- `execution_config`、`response_mapping`、确认策略和幂等策略成为版本化契约，后续扩展必须保持向后兼容。
- 查询型工具只能使用 Query 映射；复杂参数位置需在后续版本扩展配置结构。

### 6.3 需要承担的技术债务

- 确认记录存储与前端确认交互尚未实现，当前默认策略拒绝所有高风险执行。
- 幂等目前只向上游传递幂等键，尚未实现平台侧 `idempotency_records` 重放（TASK-01）。
- 平台公共 REST Tool 尚无 Connection 绑定能力，平台工具执行会返回 `TOOL_NOT_EXECUTABLE`，待后续 Adapter/平台连接策略确定。

### 6.4 对现有系统的影响

- `ToolRepository` 新增按名称读取可见候选的方法。
- `CredentialService` 新增基于可信 `TenantContext` 的凭证解析入口。
- Web 运行时组合根新增统一工具执行运行时；不改变现有连接和注册表接口。

### 6.5 对后续开发的影响

- BE-08 Runtime 必须调用该应用服务，不得恢复 MCP Client 绕行。
- API-01/API-02 需将错误码映射到外部/内部 API 契约。
- BE-09 OpenAPI 导入生成 Draft 时必须生成受支持的执行配置。
- TASK-01 接入平台幂等记录后，执行服务需在同一策略下复用幂等结果。

---

## 7. 实施要求

| 编号 | 实施事项 | 负责人 / 模块 | 状态 |
|---|---|---|---|
| I-001 | 实现 ToolExecutionService、REST 引擎和数据库适配器 | `apps/web/src/modules/tools/execution` | 已完成 |
| I-002 | 新增 Tool 可见候选查询与上下文凭证解析 | ToolRepository、CredentialService | 已完成 |
| I-003 | 组合根接入统一执行运行时 | `apps/web/src/server/identity.ts` | 已完成 |
| I-004 | 单元测试与 PostgreSQL 集成测试 | `tests/be-07-*` | 单元测试通过；集成测试待 CI |
| I-005 | 确认记录存储与运行时交互 | 后续任务 | 待开始 |
| I-006 | 平台侧幂等记录 | TASK-01 | 待开始 |

---

## 8. 验证方式

- [x] 正常参数、非法参数、未知字段和越权字段被 Schema 校验拦截。
- [x] 未发布、Draft、禁用工具和未绑定连接被拒绝。
- [x] 个人凭证失效时不回退共享凭证。
- [x] 高风险工具缺少确认时拒绝，具备有效确认记录时执行。
- [x] 上游 401/403/429/5xx、Connector 超时和限流映射为稳定错误码。
- [x] 敏感响应字段被脱敏，错误信息和审计不包含业务参数。
- [x] 审计写入失败不把已完成的执行误报为失败。
- [ ] PostgreSQL 集成测试在 Required CI Gate 中通过（需真实 PostgreSQL）。

---

## 9. 相关文档与决策

- 相关需求：SPEC.md 6.3、6.4、6.5。
- 相关设计：TECHNICAL-DESIGN.md 7.1、8.2、8.3、10。
- 相关 ADR：ADR-003（凭证隔离与 BYOK 回退）、ADR-005（PostgreSQL RLS）、ADR-006（Worker 最小权限）。

---

## 10. 决策变更记录

| 日期 | 变更内容 | 原因 |
|---|---|---|
| 2026-12-11 | 创建 ADR | BE-07 统一执行入口与 REST 契约 |

---

## 11. 后续复审

**复审触发条件：**

- 确认记录/交互能力落地。
- TASK-01 平台幂等记录接入。
- BE-09 OpenAPI 导入需要扩展参数位置或远程 `$ref` 语义。
- 需要支持 Adapter 工具或平台公共 REST Tool 时。

**复审结论：**

待确认。