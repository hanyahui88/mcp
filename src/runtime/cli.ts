#!/usr/bin/env node
/**
 * Runtime CLI 入口。
 *
 * 用法：npm run runtime:cli -- "请检查 MCP 服务状态"
 * 模型密钥只通过环境变量配置；Elicitation 在终端中逐次征求用户确认。
 */
import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { connectMcp } from "./connect.js";
import { createProviderFromEnv } from "./provider-factory.js";
import { runSkillTask } from "./service.js";

const userMessage = process.argv.slice(2).join(" ").trim();
if (!userMessage) {
  console.error('用法：npm run runtime:cli -- "请输入要执行的任务"');
  process.exitCode = 2;
} else {
  const terminal = createInterface({ input: stdin, output: stdout });
  const connection = await connectMcp(
    process.env.MCP_SERVER_URL ?? "http://127.0.0.1:8081/mcp",
    process.env.MCP_BEARER_TOKEN,
    async (request) => {
      const params = request.params;
      console.error("\nMCP 服务请求用户操作：", params.message);
      if (params.mode === "url") {
        if (!params.url) return { action: "cancel" };
        console.error("请在浏览器打开以下地址完成安全授权：", params.url);
        const answer = (await terminal.question("完成授权后输入 yes 继续，其他输入取消：")).trim().toLowerCase();
        return answer === "yes" ? { action: "accept" } : { action: "cancel" };
      }

      const answer = (await terminal.question("确认执行该操作？输入 yes 才会继续：")).trim().toLowerCase();
      if (answer !== "yes") return { action: "decline" };
      // 当前商标导入确认表单只包含 confirm 布尔字段；不对任意表单猜测并填充内容。
      const schema = params.requestedSchema;
      const properties = schema && typeof schema === "object"
        ? (schema as { properties?: Record<string, unknown> }).properties
        : undefined;
      if (!properties || !("confirm" in properties)) return { action: "decline" };
      return { action: "accept", content: { confirm: true } };
    }
  );
  try {
    // CLI 的模型调用是可选能力；未配置 Provider 时明确提示，不影响 MCP Server 独立运行。
    const provider = createProviderFromEnv();
    if (!provider) {
      throw new Error("未启用模型适配器。MCP Server 可独立使用；如需 Runtime 代为调用模型，请在 Runtime 进程配置 MODEL_PROVIDER 和对应 API Key。");
    }
    // 支持 stream 的 Provider 逐段输出最终文本；不支持的 Provider 自动回退普通响应。
    let streamed = false;
    const result = await runSkillTask(
      connection.client,
      provider,
      userMessage,
      undefined,
      (event) => {
        streamed = true;
        process.stdout.write(event.delta);
      }
    );
    if (!streamed) process.stdout.write(result.answer);
    process.stdout.write("\n");
  } finally {
    await connection.close();
    terminal.close();
  }
}
