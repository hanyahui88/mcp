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
      apiKey: "test-only-secret", endpointPolicy: async () => undefined, baseUrl: "https://example.test/v1", model: "mock-model"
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
      apiKey: "test-only-secret", endpointPolicy: async () => undefined, baseUrl: "https://example.test/v1", model: "mock"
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


import { DeepSeekProvider } from "../dist/providers/deepseek.js";

/** Mock SSE 测试覆盖分片文本与函数参数拼接，不调用真实模型服务。 */
async function testOpenAICompatibleStreaming() {
  const frames = [
    { choices: [{ delta: { content: "你好" } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_", type: "function", function: { name: "pi", arguments: '{"v' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "1", function: { name: "ng", arguments: '":1}' } }] } }] },
    { choices: [{ finish_reason: "tool_calls", delta: {} }] }
  ].map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n";
  globalThis.fetch = async (_url, init) => {
    assert.equal(JSON.parse(init.body).stream, true);
    return new Response(frames, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    const provider = new OpenAICompatibleProvider({
      apiKey: "test-only-secret", endpointPolicy: async () => undefined, baseUrl: "https://example.test/v1", model: "mock"
    });
    const deltas = [];
    const result = await provider.stream({
      messages: [{ role: "user", content: "ping" }],
      tools: [{ name: "ping", description: "ping", inputSchema: { type: "object" } }],
      onEvent: (event) => deltas.push(event.delta)
    });
    assert.equal(deltas.join(""), "你好");
    assert.equal(result.toolCalls?.[0]?.name, "ping");
    assert.deepEqual(result.toolCalls?.[0]?.arguments, { v: 1 });
  } finally { globalThis.fetch = originalFetch; }
}

/** DeepSeek 思考模式必须保留 reasoning_content，并在后续工具轮次原样回传。 */
async function testDeepSeekThinkingRoundTrip() {
  const requests = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    return new Response(JSON.stringify({ choices: [{
      finish_reason: "tool_calls",
      message: {
        content: "准备查询",
        reasoning_content: "private-reasoning-fragment",
        tool_calls: [{ id: "call-1", type: "function", function: { name: "ping", arguments: "{}" } }]
      }
    }] }), { status: 200 });
  };
  try {
    const provider = new DeepSeekProvider({
      apiKey: "test-only-secret", endpointPolicy: async () => undefined, model: "deepseek-flash", thinkingEnabled: true, reasoningEffort: "high",
      baseUrl: "https://example.test/v1"
    });
    const first = await provider.generate({
      messages: [{ role: "user", content: "ping" }],
      tools: [{ name: "ping", description: "ping", inputSchema: { type: "object" } }]
    });
    assert.equal(first.reasoningContent, "private-reasoning-fragment");
    await provider.generate({
      messages: [
        { role: "user", content: "ping" },
        { role: "assistant", content: first.content ?? "", reasoningContent: first.reasoningContent, toolCalls: first.toolCalls },
        { role: "tool", toolCallId: "call-1", content: "pong" }
      ],
      tools: [{ name: "ping", description: "ping", inputSchema: { type: "object" } }]
    });
    assert.deepEqual(requests[0].thinking, { type: "enabled" });
    assert.equal(requests[0].reasoning_effort, "high");
    assert.equal(requests[1].messages[1].reasoning_content, "private-reasoning-fragment");
  } finally { globalThis.fetch = originalFetch; }
}
await testOpenAICompatibleStreaming();
await testDeepSeekThinkingRoundTrip();
