/**
 * 独立 Runtime HTTP API 入口。
 *
 * POST /api/agent 接收任务并连接配置的 MCP Server。默认仅监听 127.0.0.1；
 * 远程部署必须在反向代理层配置 TLS、身份认证、限流和访问审计。
 * HTTP 模式不具备交互式确认 UI，因此所有 Elicitation 默认拒绝，不执行副作用操作。
 */
import "dotenv/config";
import express from "express";
import { connectMcp } from "./connect.js";
import { createProviderFromEnv } from "./provider-factory.js";
import { runSkillTask } from "./service.js";

const app = express();
app.use(express.json({ limit: "64kb" }));
app.get("/health", (_req, res) => res.json({ status: "ok", service: "mcp-skill-runtime" }));

app.post("/api/agent", async (req, res) => {
  const message = req.body?.message;
  if (typeof message !== "string" || !message.trim() || message.length > 20_000) {
    res.status(400).json({ error: "message 必须是 1 到 20000 字符的字符串。" });
    return;
  }
  const controller = new AbortController();
  // 仅在响应连接异常关闭时取消，避免正常接收完请求体后误取消任务。
  res.on("close", () => {
    if (!res.writableEnded) controller.abort(new Error("客户端已断开连接。"));
  });
  let connection: Awaited<ReturnType<typeof connectMcp>> | undefined;
  try {
    connection = await connectMcp(
      process.env.MCP_SERVER_URL ?? "http://127.0.0.1:8081/mcp",
      process.env.MCP_BEARER_TOKEN
    );
    const result = await runSkillTask(connection.client, createProviderFromEnv(), message.trim(), controller.signal);
    if (!res.headersSent) res.json({ answer: result.answer, toolCalls: result.toolCalls });
  } catch (error) {
    if (!res.headersSent) res.status(502).json({
      error: error instanceof Error ? error.message : "Runtime 执行失败。"
    });
  } finally {
    await connection?.close().catch(() => undefined);
  }
});

const host = process.env.RUNTIME_HOST ?? "127.0.0.1";
const port = Number(process.env.RUNTIME_PORT ?? "8090");
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("RUNTIME_PORT 无效。");
app.listen(port, host, () => console.error(`MCP Skill Runtime listening on http://${host}:${port}`));
