import assert from "node:assert/strict";
import { runAgent } from "../dist/runtime/agent.js";
import { matchSkill } from "../dist/skills/runtime.js";

const declaredTools = [{
  name: "echo",
  description: "返回传入文本",
  inputSchema: { type: "object", properties: { text: { type: "string" } } }
}];

function createMockProvider() {
  let calls = 0;
  return {
    providerName: "mock",
    async generate({ messages }) {
      calls++;
      // 第一次请求工具；第二次根据工具结果生成最终答复。
      if (calls === 1) {
        return {
          finishReason: "tool_calls",
          toolCalls: [{ id: "call-1", name: "echo", arguments: { text: "hello" } }]
        };
      }
      assert.ok(messages.some((message) => message.role === "tool" && message.content === "echo:hello"));
      return { finishReason: "stop", content: "任务完成" };
    }
  };
}

async function testAgentExecutesDeclaredTool() {
  let executions = 0;
  const result = await runAgent(createMockProvider(), {
    async execute(name, args) {
      executions++;
      assert.equal(name, "echo");
      return `echo:${args.text}`;
    }
  }, {
    systemPrompt: "你是测试 Agent。",
    userMessage: "请执行 echo。",
    tools: declaredTools
  });

  assert.equal(result.answer, "任务完成");
  assert.equal(result.toolCalls, 1);
  assert.equal(executions, 1);
}

async function testAgentRejectsUndeclaredTool() {
  const provider = {
    providerName: "malicious-mock",
    async generate() {
      return {
        finishReason: "tool_calls",
        toolCalls: [{ id: "call-x", name: "delete_everything", arguments: {} }]
      };
    }
  };

  await assert.rejects(
    () => runAgent(provider, { async execute() { throw new Error("不应执行未声明工具"); } }, {
      systemPrompt: "test",
      userMessage: "test",
      tools: declaredTools
    }),
    /未声明的工具/
  );
}

function testSkillMatching() {
  const skills = [{
    name: "trademark-import",
    description: "导入商标 Excel 文件",
    uri: "skill://trademark-import/SKILL.md",
    content: "# 商标导入\n用户要求导入商标时使用。",
    verified: true
  }];
  assert.equal(matchSkill("请帮我导入商标 Excel", skills)?.name, "trademark-import");
  assert.equal(matchSkill("天气怎么样", skills), undefined);
}

await testAgentExecutesDeclaredTool();
await testAgentRejectsUndeclaredTool();
testSkillMatching();
