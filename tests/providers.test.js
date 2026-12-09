import assert from "node:assert/strict";
import { OpenAICompatibleProvider } from "../dist/providers/openai-compatible.js";

const originalFetch = globalThis.fetch;

/** 使用模拟 HTTP 响应验证供应商协议映射，不请求真实模型或消耗 API 额度。 */
async function testProviderMapsToolCallsAndHistory() {
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = JSON.parse(init.body);
    return new Response(JSON.stringify({ choices: [{
      finish_reason: "tool_calls",
      message: { content: "", tool_calls: [{
        id: "call-1", type: "function",
        function: { name: "ping", arguments: "{}" }
      }] }
    }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const provider = new OpenAICompatibleProvider({
      apiKey: "test-only-secret", baseUrl: "https://example.test/v1", model: "mock-model"
    });
    const result = await provider.generate({
      messages: [{ role: "user", content: "ping" }],
      tools: [{ name: "ping", description: "health check", inputSchema: { type: "object" } }]
    });
    assert.equal(result.finishReason, "tool_calls");
    assert.equal(result.toolCalls?.[0]?.name, "ping");
    assert.equal(captured.tools[0].function.name, "ping");
    assert.equal(captured.model, "mock-model");
  } finally { globalThis.fetch = originalFetch; }
}

async function testProviderPreservesToolCallPairing() {
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = JSON.parse(init.body);
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "done" } }] }), { status: 200 });
  };
  try {
    const provider = new OpenAICompatibleProvider({
      apiKey: "test-only-secret", baseUrl: "https://example.test/v1", model: "mock"
    });
    await provider.generate({ messages: [
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "ping", arguments: {} }] },
      { role: "tool", toolCallId: "c1", content: "pong" }
    ], tools: [] });
    assert.equal(captured.messages[0].tool_calls[0].id, "c1");
    assert.equal(captured.messages[1].tool_call_id, "c1");
  } finally { globalThis.fetch = originalFetch; }
}
await testProviderMapsToolCallsAndHistory();
await testProviderPreservesToolCallPairing();
