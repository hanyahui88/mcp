/**
 * 模型无关 Agent 执行循环。
 *
 * 负责把 Skill 指令与用户请求交给模型，并按模型返回的工具调用请求执行 MCP Tool。
 * 不负责建立网络连接、不解析 Skill 文件，也不实现具体模型 API。
 */
import type { AgentRunInput, AgentRunResult, ModelProvider, RuntimeMessage, ToolExecutor } from "./types.js";

const DEFAULT_MAX_TOOL_ROUNDS = 8;

/**
 * 执行一次 Skill 驱动的 Agent 任务。
 *
 * @param provider 模型适配器。
 * @param executor MCP 工具执行器；服务端仍是业务授权的最终边界。
 * @param input 系统指令、用户问题、工具清单及取消信号。
 * @returns 最终回答、消息轨迹和工具调用次数。
 * @throws 轮数超限、取消、模型协议错误或工具执行失败时抛出异常。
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
    input.signal?.throwIfAborted();
    const response = await provider.generate({ messages: [...messages], tools: input.tools, signal: input.signal });

    if (!response.toolCalls?.length) {
      if (response.finishReason === "tool_calls") {
        throw new Error("模型声明存在工具调用，但没有返回工具调用列表。");
      }
      const answer = response.content ?? "";
      messages.push({ role: "assistant", content: answer });
      return { answer, messages, toolCalls };
    }

    if (response.finishReason !== "tool_calls") {
      throw new Error("模型返回了工具调用，但 finishReason 不是 tool_calls。");
    }

    // 必须先把 assistant 的 tool_calls 写入历史，再紧跟每个 tool 结果；
    // Chat Completions API 要求这组消息成对出现，否则后续轮次会被拒绝。
    messages.push({
      role: "assistant",
      content: response.content ?? "",
      toolCalls: response.toolCalls
    });

    const seenIds = new Set<string>();
    for (const call of response.toolCalls) {
      input.signal?.throwIfAborted();
      if (!call.id || seenIds.has(call.id)) throw new Error("模型返回了空或重复的工具调用 ID。");
      seenIds.add(call.id);

      const declared = input.tools.find((tool) => tool.name === call.name);
      if (!declared) throw new Error(`模型请求调用未声明的工具：${call.name}`);
      if (!call.arguments || typeof call.arguments !== "object" || Array.isArray(call.arguments)) {
        throw new Error(`工具 ${call.name} 的参数必须是 JSON 对象。`);
      }

      // 不在 Runtime 自动批准任何操作；服务端 Elicitation 仍必须由客户端真实确认。
      const result = await executor.execute(call.name, call.arguments, input.signal);
      messages.push({ role: "tool", toolCallId: call.id, content: result });
      toolCalls++;
    }
  }

  throw new Error(`模型工具调用超过最大轮数限制（${maxRounds}）。`);
}
