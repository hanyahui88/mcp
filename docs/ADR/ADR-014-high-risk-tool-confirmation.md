# ADR-014：高风险工具的用户确认凭证

- 状态：Accepted
- 日期：2026-12-12
- 代码验收：Required CI Gate Run #48934465295 通过；真实 MCP Client Elicitation 联调仍待完成。
- 适用范围：SaaS MCP Tool Registry、MCP Server、Web ToolExecutionService、PostgreSQL

## 背景

高风险工具不能仅凭 OAuth Scope 或模型生成的参数自动执行。旧的 DenyAllConfirmationVerifier 能 fail-closed，但会使所有高风险工具永久不可执行；把 confirmed: true 作为普通请求字段也不可信，因为模型或客户端可以自行构造该字段。

## 决策

1. MCP Server 根据 Web Tool Registry 返回的 requiresConfirmation 标记，在调用高风险工具前通过 MCP Elicitation 请求用户明确接受。
2. 用户接受后，MCP Server 通过受认证的 Web 内部 API 申请确认凭证；Web 必须重新校验当前授权、租户成员、工具发布版本和参数 Schema。
3. PostgreSQL tool_execution_confirmations 只保存 tenant、user、tool、不可变 tool version、规范化参数 SHA-256、过期时间和消费时间，不保存原始业务参数。
4. 确认凭证默认 5 分钟过期，执行时通过单条带有身份、工具版本、参数摘要、未消费和未过期条件的 UPDATE ... RETURNING 原子消费。
5. 成功签发和消费均写入审计日志；参数篡改、用户/租户不匹配、工具版本变化、过期、重复消费均拒绝。
6. MCP 客户端不支持 Elicitation、用户取消或没有明确勾选确认时，不调用 Web 确认 API，也不执行工具。
7. Worker 异步任务在任务记录尚未绑定同等确认凭证前，继续拒绝高风险工具；不得以 Worker 服务身份代替用户确认。

## 后果

- Web 仍是授权、工具发布和执行策略的最终权威。
- 确认凭证是短期、单次、精确绑定的 capability，不是通用授权 Token。
- 上游请求失败导致凭证已消费时，用户需要重新确认；不自动复用确认凭证。
- 后续 Web 管理端可以复用同一 ToolExecutionService.requestConfirmation 服务，但必须由明确的用户交互触发。
