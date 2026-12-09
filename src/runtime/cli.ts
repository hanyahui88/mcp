#!/usr/bin/env node
/**
 * Runtime CLI 入口。
 *
 * 用法：npm run runtime:cli -- "请检查 MCP 服务状态"
 * 连接地址、模型和密钥通过环境变量提供；不会把密钥写入命令行参数。
 */
import "dotenv/config";
import { connectMcp } from "./connect.js";
import { createProviderFromEnv } from "./provider-factory.js";
import { runSkillTask } from "./service.js";

const userMessage = process.argv.slice(2).join(" ").trim();
if (!userMessage) {
  console.error('用法：npm run runtime:cli -- "请输入要执行的任务"');
  process.exitCode = 2;
} else {
  const connection = await connectMcp(
    process.env.MCP_SERVER_URL ?? "http://127.0.0.1:8081/mcp",
    process.env.MCP_BEARER_TOKEN
  );
  try {
    const result = await runSkillTask(connection.client, createProviderFromEnv(), userMessage);
    process.stdout.write(result.answer + "\n");
  } finally {
    await connection.close();
  }
}
