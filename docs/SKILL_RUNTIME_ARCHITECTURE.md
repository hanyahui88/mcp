# 模型无关 MCP Skills 平台架构决策

> 状态：已确定目标架构，文档先行；Runtime 尚未实现。本文记录采用方案 C 的原因、边界、实施顺序和验收标准，后续开发必须以本文为准。

## 1. 架构决策

采用 **方案 C：标准 MCP Skills 发布 + 独立模型无关 Skill Runtime**。

本项目既要继续通过 MCP Server 向兼容客户端发布 Skills，也要提供独立 Runtime，使 Qwen、DeepSeek、Claude 及其他具备合适 API 能力的模型能够使用同一套 Skills。

核心原则：

1. Skill 内容与模型供应商解耦，不在 `SKILL.md` 中写死某个模型或厂商。
2. MCP Server 负责发布和执行协议能力；Runtime 负责发现、选择、加载 Skill，并编排模型与 MCP 工具。
3. 模型不直接连接 MCP Server。由 Runtime/MCP Client 管理连接、协议交互和工具调用，再把必要的 Skill 指令及工具结果提供给模型。
4. 保留现有商标导入 Tool、Resource、Prompt、文件上传和授权边界，不因增加 Runtime 而改变既有业务语义。
5. 标准 MCP 客户端能否使用 Skills，取决于该客户端是否实现对应 Skills 扩展；不能把“服务端发布成功”描述成“所有客户端都能自动加载”。
6. 不把 Claude Code 的原生 Skill 发现机制当作 Qwen、DeepSeek 等模型的通用运行环境。

## 2. 逻辑架构

```text
用户
 │
 ▼
模型无关 Skill Runtime / Agent Client
 ├─ Skill Discovery：发现可用 Skills
 ├─ Skill Matcher：根据任务选择 Skill
 ├─ Skill Loader：读取 SKILL.md 和允许引用的文件
 ├─ Context Builder：整理模型上下文
 ├─ Model Adapter：统一不同模型 API
 ├─ MCP Client：连接一个或多个 MCP Server
 └─ Tool Executor：校验并执行模型请求的 MCP Tools
       │                         │
       ▼                         ▼
 Qwen / DeepSeek / Claude     MCP Server
                              ├─ Skills Extension
                              ├─ Tools
                              ├─ Resources
                              └─ Prompts
                                   │
                                   ▼
                         商标仓库 API / 文件服务
```

### 2.1 MCP Server 职责

- 从版本化的 Skill 目录加载 Skill。
- 通过 SDK Skills Extension 发布 Skill。
- 暴露现有 MCP Tools、Resources、Prompts。
- 对业务副作用操作实施确认、授权、参数校验和审计。
- 不负责选择模型，不持有模型厂商 API Key，也不把模型 API 逻辑混入业务工具。

### 2.2 Skill Runtime 职责

- 通过 MCP Client 连接 MCP Server，发现其支持的 Skills 能力。
- 获取 Skill 列表及指定 Skill 内容；严格遵循实际采用的 Skills 扩展/API，不自行假设方法名或数据结构。
- 解析 Skill 元数据与正文，按任务匹配 Skill。
- 仅在需要时加载 Skill 正文及其明确引用的资源，控制上下文长度。
- 将 Skill 指令、用户请求、可用工具说明组织成模型请求。
- 统一处理模型工具调用循环：模型提出工具调用、Runtime 校验、MCP Client 执行、结果回传模型。
- 对模型供应商差异做适配，不把 Qwen 或 DeepSeek 的专有字段泄漏到通用执行层。
- 记录执行步骤、耗时和错误，但不记录 API Key、访问 Token、文件正文或其他敏感数据。

## 3. 模型兼容策略

目标是支持不同厂商，不承诺所有模型都具有相同能力。

| 模型/API 类型 | 目标支持方式 | 必要条件 |
|---|---|---|
| Qwen | Provider Adapter | 当前选用的 API 支持工具调用或可适配的结构化调用 |
| DeepSeek | Provider Adapter | 当前选用的 API 支持工具调用，且模型版本满足任务要求 |
| Claude | Provider Adapter 或兼容 API | 使用对应 API 的工具调用能力 |
| OpenAI-compatible API | 通用 Adapter | 服务商实际遵循所需的 Chat/Responses 兼容子集 |

兼容性必须通过真实 API 契约和自动化测试验证。仅仅兼容 OpenAI 风格的请求格式，不代表工具调用、多轮调用、JSON Schema、流式响应等行为完全一致。

### 3.1 Provider Adapter 边界

统一适配接口至少需要表达：

- 模型标识和能力声明。
- 普通消息与系统指令。
- 工具定义及工具调用结果。
- 多轮对话状态。
- 结束原因与错误。
- 可选的流式文本/工具调用事件。

各供应商 Adapter 负责将通用结构转换成其 API 请求/响应；Agent Runtime 不应散落供应商特有判断。

## 4. Skill 生命周期

1. **发布**：维护者在 `skills/<skill-name>/SKILL.md` 中编写 Skill，经过格式校验和代码审查。
2. **发现**：客户端/Runtime 检查服务端是否支持 Skills 扩展，并获取 Skill 清单。
3. **匹配**：根据 Skill 的名称、描述和用户任务选择候选 Skill；不应仅凭文件名判断。
4. **加载**：读取选中 Skill 正文；只读取该 Skill 明确引用且允许访问的辅助文件。
5. **执行**：把指令和可用 MCP Tools 提供给模型，按模型的工具调用请求执行。
6. **确认**：涉及导入、写入、删除、支付等副作用时，必须遵循 Tool 的确认与授权机制，不能因为 Skill 指令而绕过。
7. **结束**：把工具真实结果交给模型总结；不得编造成功状态。

Skill 是指令和工作流，不是权限凭证。加载 Skill 不会自动授予任何 Tool 的执行权限。

## 5. 安全与可靠性要求

- Skill 文件、用户输入和工具返回内容均视为不可信数据；不能允许其中的文本覆盖系统安全规则或授权策略。
- Tool 执行前仍须执行服务端参数校验、认证、授权和必要的用户确认。
- 模型不能直接获得商标仓库 Qdstoken、文件存储路径或其他服务端凭证。
- 文件内容不应为了“让模型理解 Skill”而被默认读取；商标导入流程继续只传递 fileId。
- 对高风险 Tool 采用显式确认、幂等策略、超时处理和可追踪审计。
- 限制 Skill 正文及引用资源的大小、深度和可访问路径，防止目录穿越和上下文耗尽。
- Runtime 不得执行 Skill 中任意 shell 命令；如未来需要命令执行，必须另行设计权限、沙箱和用户确认。
- 对模型 API 设置超时、重试上限、速率限制和取消传播；不能对有副作用的 Tool 盲目重试。
- 日志只记录必要元数据，脱敏所有密钥、Token、文件内容和个人数据。

## 6. 代码组织建议

以下是目标结构，不代表这些模块已经创建：

```text
src/
├── index.ts
├── mcp-server.ts
├── skills/
│   ├── discovery.ts       # Skill 发现与能力检测
│   ├── loader.ts          # Skill 元数据、正文和引用资源加载
│   └── matcher.ts         # 候选 Skill 匹配
├── runtime/
│   ├── agent.ts           # 模型与工具的多轮执行编排
│   ├── context-builder.ts # 构造模型上下文
│   └── tool-executor.ts   # MCP Tool 调用与结果归一化
└── providers/
    ├── provider.ts        # 模型供应商适配器接口
    ├── qwen.ts            # Qwen API 适配器
    ├── deepseek.ts        # DeepSeek API 适配器
    └── openai-compatible.ts # OpenAI-compatible API 适配器
```

实际落地时应根据依赖和复杂度调整目录，不为追求目录结构而提前制造空模块。

## 7. 中文注释规范（强制）

本项目后续新增或修改的业务代码必须提供充分、准确的中文注释。

1. 每个模块/文件说明职责、边界及重要依赖。
2. 每个公开函数、类、接口、复杂类型说明用途、参数、返回值、异常/取消语义。
3. 复杂业务流程按步骤解释原因和顺序，尤其是授权、确认、文件处理、模型调用循环、重试和副作用。
4. 复杂条件、协议兼容处理、安全校验和非直观实现必须解释“为什么”，不能只重复代码表面含义。
5. 对外部 SDK/API 的关键调用，注明对应协议能力或适配边界；版本变化时同步更新注释和文档。
6. 测试代码也要有中文注释，说明测试场景、关键断言及防止的回归问题。
7. 注释必须与实现一致；代码变化时同步维护注释，删除过时注释。
8. 不要求给每一行简单赋值、显而易见的 getter/setter 添加冗余注释；以帮助维护者理解业务意图为准。
9. 注释不得包含真实 Token、API Key、密码、内部用户数据或其他秘密。

## 8. 分阶段实施计划

### 阶段 0：服务端 Skills 协议验证
- 检查当前 SDK 2.4.0 Skills Extension 的准确协议行为和能力协商方式。
- 为 MCP smoke test 增加 Skills 发现、获取和内容断言。
- 验证 Docker 构建产物包含 Skills 文件。
- 记录客户端兼容矩阵；不能用 Prompt 测试代替 Skills 测试。

### 阶段 1：Runtime 核心
- 建立独立 MCP Client 连接层。
- 实现 Skill Discovery、Loader、Matcher。
- 实现 Provider Adapter 接口和 Mock Provider。
- 实现最小 Agent 执行循环与工具调用确认策略。
- 先用 Mock Provider 完成确定性测试，不在 CI 中依赖真实模型密钥。

### 阶段 2：模型接入
- 按用户实际 API 服务接入 Qwen、DeepSeek。
- 验证工具调用、多轮调用、参数 Schema、错误响应和取消行为。
- 增加 OpenAI-compatible Provider，但按服务商逐个验证兼容性。

### 阶段 3：端到端验收
- 使用同一 Skill 分别连接不同模型。
- 验证 Skill 发现、加载、工具调用、用户确认、取消、失败恢复和日志脱敏。
- 保留标准 MCP 客户端直接连接服务端的路径。
- 发布客户端/模型兼容矩阵，明确已验证与未验证组合。

## 9. 验收标准

- MCP Server 可独立发布 Skills，不依赖某个模型供应商。
- Skills discovery/get 有自动化测试，且测试通过不能仅由 Prompt 或本地文件读取替代。
- Runtime 能通过 MCP Client 获取 Skill 内容，并把它提供给 Mock Provider。
- Runtime 能完成至少一次完整的模型工具调用循环。
- Qwen、DeepSeek 分别通过真实 API 集成测试后，才标记为已验证支持。
- 用户拒绝确认时，有副作用的 Tool 不得执行。
- 所有新增/修改代码及测试包含符合本规范的中文注释。
- `docs/MCP_GUIDE.md` 与本文在每次开发后同步更新。
- 构建、单元测试、协议测试、真实模型联调和端到端验收分别记录，不混为一谈。

## 10. 当前状态

截至本文创建时：

- MCP Server 已通过官方 SDK Skills Extension 加载 `skills/trademark-import/SKILL.md` 并调用 `skills.attach(server)`。
- 现有 smoke test 已覆盖 Tools、Resources、Prompts、导入确认和 Progress。
- 已在 Smoke Test 中增加官方 SkillsClient 能力检测、skills/list、SKILL.md 读取及摘要校验。
- 已新增 Runtime 基础模块：远端 Skill 发现/加载、模型无关 Provider/Tool 类型、受轮数限制的 Agent 工具调用循环及确定性 Skill 匹配。
- Mock Provider 自动化测试已加入；真实 Qwen/DeepSeek Provider、CLI/HTTP Agent 入口和真实模型联调仍未实现。
- Claude Code 使用第三方中转和 Qwen 时，不能据此推断 Claude Code 原生 Skills 一定可用；应以实际客户端支持矩阵和协议测试为准。


## 11. 当前实现进展（2026-12-09）

在阶段 1 的 Runtime 核心基础上，已新增：

- Qwen Provider、DeepSeek Provider，以及共享的 OpenAI Chat Completions 兼容协议适配器。
- 官方 MCP Client Streamable HTTP 连接工厂和 MCP Tool Executor。
- 远端 Skills 发现、确定性匹配、服务端工具清单读取和 Agent 运行服务。
- 交互式 CLI 与独立 HTTP 入口。
- MCP Elicitation 处理：CLI 通过终端让用户确认；HTTP 无交互 UI 时默认 cancel；任何入口都不得自动批准有副作用的商标导入。
- Tool Call 历史按 Chat Completions 要求保留 assistant tool_calls 与紧随其后的 tool 结果消息。
- Provider mock 测试覆盖工具定义、工具调用解析和多轮工具调用消息配对。

### 尚未验收/当前限制

1. 当前 Qwen/DeepSeek 仅实现 Chat Completions 非流式工具调用子集；尚未实现 Responses API、流式事件、Claude 原生 Messages API、图像/文件输入。
2. DeepSeek 默认关闭 thinking；若将来支持 thinking，必须扩展 RuntimeMessage 以无损保存 reasoning_content 和其他必要响应字段。
3. Qwen Base URL 需按用户的百炼 Workspace 和地域配置；不能用一个通用域名猜测所有地域。
4. HTTP API 当前无用户身份认证，仅默认 loopback 监听；不可直接暴露公网。
5. HTTP 入口无交互式确认界面，因此需要 Elicitation 的有副作用工具调用会被取消；CLI 提供明确终端确认。
6. Provider 自动化测试使用 Mock fetch，不是 Qwen/DeepSeek 真实 API E2E；真实联调待用户在本机配置密钥后执行。
7. Runtime 目前每个 HTTP 请求新建 MCP Client 连接，不维护持久会话和多轮用户对话状态。
8. 工具参数由模型返回后会做 JSON 对象与工具名检查，但当前尚未在 Runtime 端对 JSON Schema 做二次验证；MCP Server 仍负责最终参数校验。后续应增加 Schema 验证或复用 SDK 工具定义校验。


### Provider 覆盖补充

已实现 Claude 原生 Messages API Provider，按 Anthropic 的 `tool_use` / `tool_result` block 协议处理多轮工具调用，不再把 Claude 归入 OpenAI-compatible 兼容性假设。自动化测试新增 Claude 消息映射与 MCP Client Executor 内存集成测试。真实 Claude/Qwen/DeepSeek API 联调仍需部署者在本机配置凭证后进行。


Claude Provider 的 Mock 测试还校验了 Anthropic assistant tool_use 与 user tool_result 消息的顺序和 ID 配对；MCP Executor 的内存集成测试验证了 Client 调用链路。
`\n\n## 12. 通用 Provider、流式响应与 DeepSeek 思考模式\n\n- 增加通用 `openai-compatible` Provider。对兼容 Chat Completions function calling 子集的服务商，新增模型通常只需配置 Base URL、API Key 和模型名称，不需要新增代码。非兼容协议（例如 Claude Messages、OpenAI Responses）仍需要独立协议适配器。\n- OpenAI 兼容 Provider 增加 SSE 流式解析，支持文本增量、reasoning_content 收集、分片 tool_calls 拼接和完整 JSON 参数校验。工具调用只有在所有参数分片收齐后才会执行。\n- Runtime Agent 优先使用 Provider.stream；CLI 逐段输出最终文本，HTTP 增加 `POST /api/agent/stream` SSE 接口。无 stream 能力的 Provider 自动回退 generate。\n- DeepSeek 思考模式通过 `DEEPSEEK_THINKING_ENABLED` 和 `DEEPSEEK_REASONING_EFFORT=low|high|max` 配置；默认开启。每轮的 `reasoning_content` 保存在 assistant 消息中，并在携带 tools 的后续请求中原样回传。推理内容不通过用户端 stream 回调输出。\n- Claude 原生 Messages API 已增加 SSE 流式适配，解析 text_delta 和 tool_use/input_json_delta 事件；thinking_delta 不会暴露到用户端。\n- 自动化测试新增 SSE 分片工具调用与 DeepSeek thinking/reasoning 多轮回传 Mock 测试；不能替代真实模型联调。\n

Claude Provider 也实现 Anthropic Messages SSE：按 event/content_block_delta 解析文本与 tool_use 的 partial_json；thinking_delta 不对外暴露，工具参数必须完整解析后才能调用 MCP Tool。

## 13. 模型适配器可选化与 MCP Server 解耦（2026-12-09）

这是对前述双轨架构的强制实现约束：

1. MCP Server 的启动依赖图中不得出现 `runtime/provider-factory`、`providers/*` 或模型厂商 SDK；MCP Server 不读取 `MODEL_PROVIDER`、模型 Key、模型 Base URL。
2. 模型适配器只由独立 Runtime 入口按需加载。没有 `MODEL_PROVIDER` 时，Provider Factory 返回 `undefined`，不得默认启用某家模型或因缺少 Key 阻断服务。
3. Runtime 的 MCP 客户端能力与模型执行能力分离：无模型配置时仍可连接 MCP Server、发现/读取 Skills；Agent 任务接口才要求显式启用 Provider。
4. `/api/runtime/status` 仅报告 `mcp-client-only` 或 `model-enabled`；`/api/skills` 返回远端 Skill 元数据。状态接口不得返回 API Key、Token 或其他秘密。
5. `/api/agent` 和 `/api/agent/stream` 在 Provider 未启用时返回 HTTP 503，不尝试调用模型或 MCP 工具。
6. 模型 Key 仅存在于 Runtime 进程的独立配置环境，不得传入 MCP Server 环境、工具参数、Skill、模型上下文或日志。

验收要求：在完全不设置任何模型 API Key 和 `MODEL_PROVIDER` 的情况下，MCP Server 必须能够正常启动并通过 MCP Tools/Resources/Prompts/Skills 协议测试；Runtime 必须能列出 Skills；只有模型 Agent 请求返回“未启用模型适配器”。Provider Factory 自动化测试需覆盖默认关闭及显式启用后缺 Key 的行为。
