/**
 * 模型无关 Agent 执行循环。
 *
 * 支持增量文本输出与多轮工具调用；DeepSeek reasoning_content 只保存用于协议续接，
 * 不通过 onStream 暴露给用户。工具调用参数必须完整接收后才会执行。
 */
import type { AgentRunInput, AgentRunResult, ModelProvider, RuntimeMessage, ToolExecutor } from "./types.js";

const DEFAULT_MAX_TOOL_ROUNDS = 8;

/** 运行一次 Skill Agent；优先使用 Provider 流式能力，不支持时回退普通请求。 */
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
    const request = { messages: [...messages], tools: input.tools, signal: input.signal };
    const response = input.onStream && provider.stream
      ? await provider.stream({ ...request, onEvent: input.onStream })
      : await provider.generate(request);

    if (!response.toolCalls?.length) {
      if (response.finishReason === "tool_calls") throw new Error("模型声明存在工具调用，但没有返回工具调用列表。");
      const answer = response.content ?? "";
      messages.push({
        role: "assistant",
        content: answer,
        ...(response.reasoningContent ? { reasoningContent: response.reasoningContent } : {})
      });
      return { answer, messages, toolCalls };
    }
    if (response.finishReason !== "tool_calls") throw new Error("模型返回了工具调用，但 finishReason 不是 tool_calls。");

    // 必须保留 assistant tool_calls 和 reasoning_content，再紧跟 tool 结果消息。
    messages.push({
      role: "assistant",
      content: response.content ?? "",
      toolCalls: response.toolCalls,
      ...(response.reasoningContent ? { reasoningContent: response.reasoningContent } : {})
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
      // MCP Server 仍负责最终授权和 Elicitation；Runtime 不自动批准有副作用操作。
      const result = await executor.execute(call.name, call.arguments, input.signal);
      messages.push({ role: "tool", toolCallId: call.id, content: result });
      toolCalls++;
    }
  }
  throw new Error(`模型工具调用超过最大轮数限制（${maxRounds}）。`);
}
