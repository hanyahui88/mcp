# ADR-011：OpenAPI 3.x 导入与受限 Tool Draft 生成

> 决策编号：ADR-011
>
> 创建日期：2026-12-11
>
> 决策状态：已接受
>
> 决策人：项目维护者（BE-09 实现评审）

---

## 1. 背景与问题

SPEC 6.4 要求支持 OpenAPI 3.x URL/文件导入并生成待审核 Draft。BE-07 已定义可配置 REST 执行契约，但 OpenAPI 文档包含大量 BE-07 暂不支持的关键字和参数位置；如果自动发布或静默丢弃配置，会把不可执行的 Tool 暴露给模型。

## 2. 决策目标与约束

### 2.1 决策目标

- 支持 OpenAPI 3.x JSON/YAML 解析和候选 API 筛选。
- 只生成通过 BE-06 Registry 校验的 Draft，绝不自动发布。
- URL 拉取必须经过 SEC-01 Connector；远程 `$ref` 默认拒绝。
- 单个操作失败不阻断整份文档，错误带 JSON Pointer。

### 2.2 约束条件

| 约束 | 说明 |
|---|---|
| 技术约束 | 使用 `yaml` 解析 YAML；不引入完整 OpenAPI 代码生成器 |
| 安全约束 | 远程引用、超大文档和 SSRF 必须先拒绝 |
| 兼容性约束 | 生成结果必须能通过 BE-06 `validateToolDefinition` |

## 3. 候选方案

### 方案 A：引入完整 OpenAPI 工具链并自动发布

能力完整但依赖重、行为难控，且违反“导入只生成 Draft”。

### 方案 B：受限解析器 + Draft 生成（最终选择）

只支持 BE-07 能执行的子集；不支持的操作标记原因并跳过。

## 4. 决策结果

<badge>已接受</badge>

**最终选择：** 方案 B。

**决策内容：**

1. 文档仅支持 OpenAPI 3.x、对象根节点、`info.title` 和 `paths`；单文档最大 1 MiB、最多 500 paths / 1000 operations。
2. 全局扫描 `$ref`：任何非 `#/` 引用直接拒绝；本地引用检测循环。
3. 参数映射：
   - Path 参数进入路径模板并必须 `required`。
   - GET/HEAD/DELETE 的 Query 参数进入 inputSchema。
   - POST/PUT/PATCH 的请求体仅支持 JSON 或表单 Object Schema；写操作的 Query/Header/Cookie 参数暂不支持并标记原因。
4. Schema 只保留 BE-06/07 支持的受限关键字；`oneOf/anyOf/allOf/not` 视为不支持；`additionalProperties` 固定为 false。
5. 方法风险：GET/HEAD low，POST/PUT/PATCH medium，DELETE high；高风险要求确认；写操作默认启用幂等键。
6. operationId 重复时自动追加序号，不覆盖已有 Draft。
7. 生成的 Draft 必须再次通过 `validateToolDefinition`；失败项转为 `/drafts/{i}` 错误。
8. URL 导入由 `OpenApiImportService` 经 Connector 拉取，导入服务不直接 fetch。

**异步执行边界：** API 在同一租户事务中写入 `openapi_imports` 与 Outbox；Worker 通过 BullMQ 稳定事件 ID 触发 Web 内部处理接口。Web 从数据库重建创建者和连接上下文，再经 SEC-01 Connector 拉取 URL、调用受限解析器并持久化 candidates/Drafts/errors。原始文档仅用于处理，不在状态 API 中回显；Draft 不自动写入发布状态。

## 5. 决策理由

- 安全性：远程 `$ref`、SSRF 和超大文档在解析/拉取阶段拒绝。
- 可维护性：受限子集与 BE-07 执行契约一一对应，避免“导入成功但不可执行”。
- 可审核性：每个操作独立成功/失败，错误可定位；Draft 仍需人工审核发布。

## 6. 决策影响

- 正面：普通 OpenAPI 操作可快速进入 Draft 审核。
- 负面：复杂参数位置和组合 Schema 暂不支持，需要后续扩展执行契约。
- 技术债务：异步导入、原始文档存储和导入记录待 TASK-01/TASK-02/OBJ-01。
- 后续影响：BE-12 UI 需要展示 candidates、errors 和 Draft 预览；扩展参数位置时必须同步 BE-07 与 ADR-009。

## 7. 实施要求

| 编号 | 实施事项 | 负责人 / 模块 | 状态 |
|---|---|---|---|
| I-001 | 纯解析/引用/Schema 收敛 | `adapters/openapi` | 已完成 |
| I-002 | Draft 生成与名称去重 | `adapters/openapi` | 已完成 |
| I-003 | Connector URL 导入与 Registry 校验 | `apps/web/src/modules/openapi` | 已完成 |
| I-004 | 异步 Worker 与导入记录 | BE-09 | 已实现，待 Required CI Gate |

## 8. 验证方式

- [x] JSON/YAML、远程 `$ref`、循环引用、重复 operationId、筛选和超大文档测试通过。
- [x] SSRF/拉取失败映射稳定错误码。
- [x] 所有生成 Draft 通过 BE-06 注册表校验。
- [ ] 异步 Outbox/BullMQ/Worker/Web 内部 API 与 PostgreSQL 状态迁移通过 Required CI Gate。

## 9. 相关文档与决策

- SPEC.md 6.4。
- TECHNICAL-DESIGN.md 7.2、8.2。
- ADR-009（REST 执行契约）、ADR-007（运行时基线）。

## 10. 决策变更记录

| 日期 | 变更内容 | 原因 |
|---|---|---|
| 2026-12-11 | 创建 ADR | BE-09 OpenAPI 导入契约 |

## 11. 后续复审

**触发条件：** 需要支持写操作 Query/Header、组合 Schema 或远程受控 `$ref` 时。
**复审结论：** 异步导入已按 I-004 实施，解析子集边界保持不变。