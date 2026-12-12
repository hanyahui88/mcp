# ADR-015：SaaS API 机器契约与 OpenAPI 规范化

> 决策编号：ADR-015
>
> 创建日期：2026-12-11
>
> 决策状态：已接受
>
> 决策人：项目维护者（API-01 实现评审）

---

## 1. 背景与问题

API-DESIGN 提供接口目录和部分示例，但目录不等于可生成、可验证的契约。现有 Route Handler 的错误响应存在 `{error}`、裸资源等差异；如果继续先写路由再补契约，会出现字段、错误码和幂等语义不一致。

## 2. 决策目标与约束

- 已排期 API 具备 OpenAPI 3.x 请求/响应定义。
- 每个操作有稳定 operationId、认证要求、错误响应和幂等标记。
- Zod/TypeScript 契约与 OpenAPI 保持一致。
- 未进入开发的新接口必须先补充契约。

## 3. 候选方案

**方案 A：只维护 API-DESIGN 文档。** 无法机器校验。
**方案 B：生成 OpenAPI 机器契约 + Zod 请求契约（最终选择）。**

## 4. 决策结果

<badge>已接受</badge>

1. `scripts/api01/generate-contract.mjs` 生成 `packages/contracts/openapi/saas-v1.json`，作为已排期 API 的权威机器契约。
2. 成功响应统一 `{code:0,message,data}`；错误响应 `{code,message,requestId}`，不返回 SQL、堆栈、凭证或上游正文。
3. 公共认证端点 `security: []`；内部 MCP 端点要求独立服务身份；其余默认会话 Cookie。
4. 所有幂等操作声明 `Idempotency-Key` Header 和 `x-idempotent`；所有路径参数必须声明且 required。
5. `packages/contracts/src/saas-api.ts` 提供 Zod 请求/错误契约；未知字段默认拒绝。
6. 测试校验 OpenAPI 3.x 有效性、operationId 唯一、引用可解析、路径参数、幂等 Header、内部服务身份和 Zod 示例。
7. 现有 Route Handler 的 `{error}`/裸资源响应对齐由 API-02 完成；在完成前不得宣称接口已符合契约。

## 5. 决策影响

- 正面：路由开发有可验证输入；错误/幂等语义统一；契约漂移可测试发现。
- 负面：契约生成器和 spec 需要随接口演进维护。
- 技术债务：未排期领域（MCP Client、OAuth、审计、用量）尚未纳入契约；OpenAPI 与实际 Route 响应暂不完全一致。
- 后续影响：API-02 必须按契约实现统一响应封装、内部服务身份和错误码。

## 6. 实施要求与验证

| 编号 | 实施事项 | 状态 |
|---|---|---|
| I-001 | OpenAPI 生成器与 spec | 已完成 |
| I-002 | Zod 请求/错误契约 | 已完成 |
| I-003 | 契约一致性测试 | 已完成 |
| I-004 | Route Handler 响应/内部 API 对齐 | API-02 待开始 |

- [x] OpenAPI 3.x 校验、operationId 唯一、引用解析、路径参数和幂等 Header 测试。
- [x] Zod 合约接受合法请求并拒绝未知字段/非法枚举。
- [ ] 所有 Route Handler 与契约一致（API-02）。

## 7. 相关文档

- API-DESIGN.md 第 7 章、4.7、6.1、6.2。
- TECHNICAL-DESIGN.md 7.9。
- ADR-009（REST 执行契约）。