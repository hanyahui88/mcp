import assert from "node:assert/strict";
import { ClaudeProvider } from "../dist/providers/claude.js";

const originalFetch = globalThis.fetch;

/** Mock Claude Messages API，检查原生 tool_use/tool_result 轮次转换。 */
async function testClaudeToolUseAndResultMapping() {
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = JSON.parse(init.body);
    return new Response(JSON.stringify({
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "toolu_1", name: "ping", input: {} }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const provider = new ClaudeProvider({
      apiKey: "test-only-secret", endpointPolicy: async () => undefined, model: "test-claude", baseUrl: "https://example.test"
    });
    const result = await provider.generate({
      messages: [
        { role: "system", content: "safe" },
        { role: "assistant", content: "", toolCalls: [{ id: "toolu_old", name: "ping", arguments: {} }] },
        { role: "tool", toolCallId: "toolu_old", content: "pong" },
        { role: "user", content: "continue" }
      ],
      tools: [{ name: "ping", description: "health", inputSchema: { type: "object" } }]
    });
    assert.equal(result.finishReason, "tool_calls");
    assert.equal(result.toolCalls?.[0]?.id, "toolu_1");
    assert.equal(captured.system, "safe");
    assert.equal(captured.tools[0].input_schema.type, "object");
    assert.equal(captured.messages[0].content[0].type, "tool_use");
    assert.equal(captured.messages[1].content[0].type, "tool_result");
    assert.equal(captured.messages[1].content[0].tool_use_id, "toolu_old");
  } finally {
    globalThis.fetch = originalFetch;
  }
}
await testClaudeToolUseAndResultMapping();


/** Mock Anthropic SSE 测试验证文本增量和分片 tool_use JSON 的拼接。 */
async function testClaudeStreaming() {
  const frames = [
    ["message_start", { type: "message_start", message: { id: "m1" } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } }],
    ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_2", name: "ping", input: {} } }],
    ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"v' } }],
    ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '":2}' } }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" } }],
    ["message_stop", { type: "message_stop" }]
  ].map(([event, payload]) => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`).join("");
  globalThis.fetch = async (_url, init) => {
    assert.equal(JSON.parse(init.body).stream, true);
    return new Response(frames, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    const provider = new ClaudeProvider({
      apiKey: "test-only-secret", endpointPolicy: async () => undefined, model: "test-claude", baseUrl: "https://example.test"
    });
    const deltas = [];
    const result = await provider.stream({
      messages: [{ role: "user", content: "ping" }],
      tools: [{ name: "ping", description: "ping", inputSchema: { type: "object" } }],
      onEvent: (event) => deltas.push(event.delta)
    });
    assert.equal(deltas.join(""), "Hello");
    assert.equal(result.toolCalls?.[0]?.id, "toolu_2");
    assert.deepEqual(result.toolCalls?.[0]?.arguments, { v: 2 });
  } finally {
    globalThis.fetch = originalFetch;
  }
}
await testClaudeStreaming();
