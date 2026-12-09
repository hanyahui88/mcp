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
      apiKey: "test-only-secret", model: "test-claude", baseUrl: "https://example.test"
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
    assert.equal(captured.messages[1].content[0].type, "tool_use");
    assert.equal(captured.messages[2].content[0].type, "tool_result");
    assert.equal(captured.messages[2].content[0].tool_use_id, "toolu_old");
  } finally {
    globalThis.fetch = originalFetch;
  }
}
await testClaudeToolUseAndResultMapping();
