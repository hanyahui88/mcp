/**
 * 独立 Runtime HTTP API。
 *
 * 默认仅监听 loopback；公网部署必须增加 TLS、身份认证、限流和审计。
 * 普通 HTTP 与 SSE 两种入口均不提供用户确认 UI，Elicitation 默认取消。
 */
import "dotenv/config";
import express from "express";
import { connectMcp } from "./connect.js";
import { createProviderFromEnv, hasModelProviderConfigured } from "./provider-factory.js";
import { discoverSkills } from "../skills/runtime.js";
import { runSkillTask } from "./service.js";

const app = express();
app.use(express.json({ limit: "64kb" }));
app.get("/health", (_req, res) => res.json({ status: "ok", service: "mcp-skill-runtime" }));

/**
 * 查询 Runtime 的可选模型状态；只返回是否显式启用，不泄露密钥或模型配置。
 * MCP Server 本身不读取该状态，也不依赖任何模型环境变量。
 */
app.get("/api/runtime/status", (_req, res) => {
  res.json({
    status: "ok",
    mode: hasModelProviderConfigured() ? "model-enabled" : "mcp-client-only"
  });
});

/**
 * 在没有模型 API Key 的情况下，仍允许 Runtime 作为 MCP Client 发现和读取 Skills。
 * 只返回 Skill 元数据，不把 Skill 正文、服务端 Token 或文件内容暴露到状态接口。
 */
app.get("/api/skills", async (_req, res) => {
  let connection: Awaited<ReturnType<typeof connectMcp>> | undefined;
  try {
    connection = await connectMcp(
      process.env.MCP_SERVER_URL ?? "http://127.0.0.1:8081/mcp",
      process.env.MCP_BEARER_TOKEN
    );
    const skills = await discoverSkills(connection.client);
    res.json({ skills: skills.map(({ name, description, uri, verified }) => ({ name, description, uri, verified })) });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Skill 发现失败。" });
  } finally {
    await connection?.close().catch(() => undefined);
  }
});

/** 校验统一的用户任务输入，限制长度以控制上下文与资源消耗。 */
function readMessage(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const message = (body as { message?: unknown }).message;
  return typeof message === "string" && message.trim() && message.length <= 20_000
    ? message.trim()
    : undefined;
}

/** 绑定响应断开取消信号，避免客户端已离开后继续请求模型。 */
function abortOnDisconnect(res: express.Response): AbortController {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort(new Error("客户端已断开连接。"));
  });
  return controller;
}

app.post("/api/agent", async (req, res) => {
  const message = readMessage(req.body);
  if (!message) { res.status(400).json({ error: "message 必须是 1 到 20000 字符的字符串。" }); return; }
  const provider = createProviderFromEnv();
  if (!provider) {
    res.status(503).json({ error: "当前 Runtime 未启用模型适配器。MCP Server 和 Skills 仍可独立使用；如需由 Runtime 调用模型，请在 Runtime 进程配置 MODEL_PROVIDER 及对应凭证。" });
    return;
  }
  const controller = abortOnDisconnect(res);
  let connection: Awaited<ReturnType<typeof connectMcp>> | undefined;
  try {
    connection = await connectMcp(
      process.env.MCP_SERVER_URL ?? "http://127.0.0.1:8081/mcp",
      process.env.MCP_BEARER_TOKEN
    );
    const result = await runSkillTask(connection.client, provider, message, controller.signal);
    if (!res.headersSent) res.json({ answer: result.answer, toolCalls: result.toolCalls });
  } catch (error) {
    if (!res.headersSent) res.status(502).json({ error: error instanceof Error ? error.message : "Runtime 执行失败。" });
  } finally { await connection?.close().catch(() => undefined); }
});

/** SSE 端点只发送最终回答文本增量，不向客户端发送 DeepSeek reasoning_content。 */
app.post("/api/agent/stream", async (req, res) => {
  const message = readMessage(req.body);
  if (!message) { res.status(400).json({ error: "message 必须是 1 到 20000 字符的字符串。" }); return; }
  const provider = createProviderFromEnv();
  if (!provider) {
    res.status(503).json({ error: "当前 Runtime 未启用模型适配器。MCP Server 和 Skills 仍可独立使用；如需由 Runtime 调用模型，请在 Runtime 进程配置 MODEL_PROVIDER 及对应凭证。" });
    return;
  }
  const controller = abortOnDisconnect(res);
  let connection: Awaited<ReturnType<typeof connectMcp>> | undefined;
  try {
    connection = await connectMcp(
      process.env.MCP_SERVER_URL ?? "http://127.0.0.1:8081/mcp",
      process.env.MCP_BEARER_TOKEN
    );
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    const result = await runSkillTask(
      connection.client,
      provider,
      message,
      controller.signal,
      (event) => res.write(`event: token\ndata: ${JSON.stringify(event)}\n\n`)
    );
    if (!controller.signal.aborted) {
      res.write(`event: done\ndata: ${JSON.stringify({ answer: result.answer, toolCalls: result.toolCalls })}\n\n`);
      res.end();
    }
  } catch (error) {
    if (!res.headersSent) res.status(502).json({ error: error instanceof Error ? error.message : "Runtime 执行失败。" });
    else if (!controller.signal.aborted) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: error instanceof Error ? error.message : "Runtime 执行失败。" })}\n\n`);
      res.end();
    }
  } finally { await connection?.close().catch(() => undefined); }
});

const host = process.env.RUNTIME_HOST ?? "127.0.0.1";
const port = Number(process.env.RUNTIME_PORT ?? "8090");
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("RUNTIME_PORT 无效。");
app.listen(port, host, () => console.error(`MCP Skill Runtime listening on http://${host}:${port}`));
