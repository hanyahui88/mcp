/**
 * 模型无关 Agent 执行循环。
 *
 * 负责把 Skill 指令与用户请求交给模型，并按模型返回的工具调用请求执行 MCP Tool。
 * 不负责建立网络连接、不解析 Skill 文件，也不实现具体模型 API。
 */

import type {
  AgentRunInput,
  AgentRunResult,
  ModelProvider,
  RuntimeMessage,
  ToolExecutor
} from "./types.js";

/** 默认限制工具调用轮数，避免模型陷入无限调用循环。 */
const DEFAULT_MAX_TOOL_ROUNDS = 8;

/**
 * 执行一次 Skill 驱动的 Agent 任务。
 *
 * @param provider 模型适配器，例如 Qwen 或 DeepSeek Provider。
 * @param executor MCP 工具执行器；必须在其内部继续执行服务端权限和确认策略。
 * @param input 系统指令、用户问题、工具清单及取消信号。
 * @returns 最终回答、完整的非敏感消息轨迹和工具调用次数。
 * @throws 当工具轮数超限、请求被取消或模型/工具执行失败时抛出异常。
 */
export async function runAgent(
  provider: ModelProvider,
  executor: ToolExecutor,
  input: AgentRunInput
): Promise<AgentRunResult> {
  const maxRounds = input.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 32) {
    throw new RangeError("maxToolRounds 必须是 1 到 32 之间的整数。");
  }

  const messages: RuntimeMessage[] = [
    { role: "system", content: input.systemPrompt },
    { role: "user", content: input.userMessage }
  ];
  let toolCalls = 0;

  for (let round = 0; round < maxRounds; round++) {
    // 在每轮模型请求前检查取消状态，避免取消后继续触发新一轮副作用。
    input.signal?.throwIfAborted();

    const response = await provider.generate({
      messages: [...messages],
      tools: input.tools,
      signal: input.signal
    });

    if (response.content) {
      messages.push({ role: "assistant", content: response.content });
    }

    // 没有工具调用时，本轮模型文本即为最终回答。
    if (!response.toolCalls?.length) {
      return {
        answer: response.content ?? "",
        messages,
        toolCalls
      };
    }

    if (response.finishReason !== "tool_calls") {
      throw new Error("模型返回了工具调用，但 finishReason 不是 tool_calls。");
    }

    for (const call of response.toolCalls) {
      input.signal?.throwIfAborted();

      // 仅允许调用本轮向模型公开的工具，避免模型伪造未授权工具名称。
      const declaredTool = input.tools.find((tool) => tool.name === call.name);
      if (!declaredTool) {
        throw new Error(`模型请求调用未声明的工具：${call.name}`);
      }

      // 不在 Runtime 绕过服务端确认；MCP Server 仍是业务授权的最终边界。
      const result = await executor.execute(call.name, call.arguments, input.signal);
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: result
      });
      toolCalls++;
    }
  }

  throw new Error(`模型工具调用超过最大轮数限制（${maxRounds}）。`);
}
