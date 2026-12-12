#!/usr/bin/env node
import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import multer from "multer";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";
import { config } from "./config.js";
import { ApplicationError, toErrorResponse } from "@mcp/contracts";
import { configureLogger, createRequestContextMiddleware, getRequestContext, logger, startTelemetry } from "@mcp/observability";
import { randomUUID } from "node:crypto";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { fileStorage } from "./file-storage.js";
import { WebInternalApiClient, type InternalApiIdentity } from "./internal-api/client.js";
import { createSaasSkillExtension } from "./internal-api/skills-catalog.js";
import { createMcpServer } from "./mcp-server.js";
import { tokenStorage } from "./token-storage.js";
import { createAuth0TokenVerifier, createProtectedResourceMetadata } from "./auth/auth0.js";
import { createMcpOAuthMiddleware } from "./auth/middleware.js";

configureLogger(config.logLevel);
startTelemetry(config.serviceName, config.environment);
let isReady = false;
// SaaS MCP 网关不初始化本地文件存储或旧商标仓库 Token。
if (!config.internalApi) {
  await fileStorage.initialize();
  await tokenStorage.initialize();
  fileStorage.startCleanup();
}
isReady = true;

const app = createMcpExpressApp(
  config.host === "127.0.0.1" || config.host === "localhost"
    ? undefined
    : { host: config.host, allowedHosts: config.allowedHosts }
);

app.use(createRequestContextMiddleware({ service: config.serviceName, requestIdHeader: config.requestIdHeader, environment: config.environment }));
app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on("finish", () => logger.info("http request completed", {
    method: req.method,
    path: req.path,
    statusCode: res.statusCode,
    durationMs: Date.now() - startedAt
  }));
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.upload.maxFileSizeBytes, files: 1 }
});

// 授权页面只服务于本机手动授权流程；公网监听时禁用，避免明文 Token 入口暴露。
const isLoopbackRequest = (req: express.Request): boolean => {
  const address = req.socket.remoteAddress ?? "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
};

if (!config.internalApi) {
app.get("/auth", (req, res) => {
  if (!isLoopbackRequest(req) || (config.host !== "127.0.0.1" && config.host !== "localhost")) {
    res.status(403).send("本机授权页面仅允许服务绑定 localhost/127.0.0.1 时访问。");
    return;
  }
  res.type("html").send(`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>商标仓库授权</title>
<style>body{font:16px system-ui;max-width:560px;margin:48px auto;padding:0 20px}input,button{box-sizing:border-box;width:100%;padding:12px;margin:8px 0}input{font-family:monospace}button{cursor:pointer}#status{white-space:pre-wrap}</style>
<h1>商标仓库授权</h1>
<p>先登录 <a href="http://localhost:8082/" target="_blank" rel="noreferrer">商标仓库</a>，在浏览器开发者工具 Console 执行 <code>copy(localStorage.getItem("Qdstoken"))</code>，然后粘贴到下方。</p>
<form id="form"><label for="token">Qdstoken</label><input id="token" type="password" autocomplete="off" required><button>安全保存 Token</button></form>
<button id="logout" type="button">清除本机授权</button><p id="status" role="status"></p>
<script>
const status=document.querySelector("#status");
document.querySelector("#form").addEventListener("submit",async e=>{e.preventDefault();const field=document.querySelector("#token");const token=field.value;try{const r=await fetch("/api/auth/token",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token})});const d=await r.json();status.textContent=r.ok?d.message:(d.message||"授权失败");if(r.ok){field.value="";}}catch{status.textContent="请求失败，请确认 MCP 服务仍在运行。"}});
document.querySelector("#logout").addEventListener("click",async()=>{try{const r=await fetch("/api/auth/logout",{method:"POST"});status.textContent=r.ok?"本机授权已清除。":"清除授权失败。"}catch{status.textContent="请求失败。"}});
</script></html>`);
});

const requireLocalOrigin = (req: express.Request, res: express.Response): boolean => {
  if (!isLoopbackRequest(req) || (config.host !== "127.0.0.1" && config.host !== "localhost")) {
    res.status(403).json(toErrorResponse(new ApplicationError("FORBIDDEN", "仅允许本机访问授权接口。"), getRequestContext()?.requestId ?? "unknown").body);
    return false;
  }
  const origin = req.get("origin");
  const host = req.get("host");
  try {
    if (!origin || !host || new URL(origin).host !== host) throw new Error("origin mismatch");
  } catch {
    res.status(403).json(toErrorResponse(new ApplicationError("FORBIDDEN", "授权请求来源校验失败。"), getRequestContext()?.requestId ?? "unknown").body);
    return false;
  }
  return true;
};

app.post("/api/auth/token", async (req, res, next) => {
  try {
    if (!requireLocalOrigin(req, res)) return;
    const token = req.body?.token;
    if (typeof token !== "string" || token.trim().length < 8 || token.length > 8192 || /[\\r\\n]/.test(token)) {
      next(new ApplicationError("VALIDATION_ERROR", "Token 格式无效，请重新复制 Qdstoken。"));
      return;
    }
    await tokenStorage.setToken(token.trim());
    res.json({ authorized: true, message: "授权成功，Token 已保存在 MCP 服务端本机。" });
  } catch (error) { next(error); }
});

app.get("/api/auth/status", async (_req, res, next) => {
  try { res.json({ authorized: await tokenStorage.hasToken() }); }
  catch (error) { next(error); }
});

app.post("/api/auth/logout", async (req, res, next) => {
  try {
    if (!requireLocalOrigin(req, res)) return;
    await tokenStorage.clear();
    res.json({ authorized: false, message: "本机授权已清除。" });
  } catch (error) { next(error); }
});

}

app.get("/health/live", (_req, res) => {
  res.json({ status: "ok", service: config.serviceName, runtime: "node" });
});

app.get("/health/ready", (_req, res) => {
  if (!isReady) {
    res.status(503).json({ status: "not_ready", service: config.serviceName });
    return;
  }
  res.json({ status: "ready", service: config.serviceName });
});

// 兼容旧探针路径；新部署应使用独立的 live / ready 探针。
app.get("/health", (_req, res) => {
  res.json({ status: isReady ? "ok" : "starting", service: config.serviceName, runtime: "node" });
});

if (!config.internalApi) {
app.post("/api/files", upload.single("file"), async (req, res, next) => {
  try {
    if (!req.file) {
      next(new ApplicationError("VALIDATION_ERROR", "缺少 file 文件字段。"));
      return;
    }
    const result = await fileStorage.store(req.file.originalname, req.file.buffer);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

}

const skillsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../skills");
const localSkills = config.internalApi ? null : await loadSkills(skillsDirectory);
const internalApiClient = config.internalApi ? new WebInternalApiClient(config.internalApi) : null;

function identityFromAuthInfo(authInfo: AuthInfo | undefined, requestInfo?: Request): InternalApiIdentity {
  const extra = authInfo?.extra;
  const required = (key: string): string => {
    const value = extra?.[key];
    if (typeof value !== "string" || !value.trim()) {
      throw new Error("MCP Access Token 缺少必需的租户身份声明。");
    }
    return value;
  };
  if (!authInfo || !internalApiClient) {
    throw new Error("SaaS MCP 请求缺少已验证的 OAuth 身份。");
  }
  return {
    tenantId: required("tenantId"),
    userId: required("userId"),
    issuer: required("issuer"),
    subject: required("subject"),
    clientId: authInfo.clientId,
    authorizationId: required("authorizationId"),
    scopes: authInfo.scopes,
    requestId: getRequestContext()?.requestId ??
      requestInfo?.headers.get(config.requestIdHeader) ??
      randomUUID()
  };
}

// createMcpHandler creates a fresh MCP Server for each HTTP request. This keeps
// each tenant's tool registry and execution identity isolated per exchange.
const mcpHandler = createMcpHandler(async ({ authInfo, requestInfo }) => {
  if (!config.internalApi || !internalApiClient) return createMcpServer(localSkills!);
  const identity = identityFromAuthInfo(authInfo, requestInfo);
  const saasSkills = createSaasSkillExtension(internalApiClient, identity);
  return createMcpServer(saasSkills, { internalApiClient, identity });
});
const nodeMcpHandler = toNodeHandler(mcpHandler);
const mcpOAuthMiddleware: express.RequestHandler = config.mcpOAuth
  ? createMcpOAuthMiddleware({
    verifyAccessToken: createAuth0TokenVerifier(config.mcpOAuth),
    resourceMetadataUrl: new URL(
      "/.well-known/oauth-protected-resource/mcp",
      new URL(config.mcpOAuth.resourceUrl).origin
    ).toString()
  })
  : (_req, _res, next) => next();

if (config.mcpOAuth) {
  const metadata = createProtectedResourceMetadata(config.mcpOAuth);
  app.get("/.well-known/oauth-protected-resource/mcp", (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(metadata);
  });
}

// createMcpExpressApp already runs express.json(); pass the parsed body because the request stream is consumed.
app.all("/mcp", mcpOAuthMiddleware, (req, res) => void nodeMcpHandler(req, res, req.body));

app.use((
  error: unknown,
  _req: express.Request,
  res: express.Response,
  _next: express.NextFunction
) => {
  const mappedError = error instanceof multer.MulterError
    ? new ApplicationError(
      error.code === "LIMIT_FILE_SIZE" ? "PAYLOAD_TOO_LARGE" : "VALIDATION_ERROR",
      error.code === "LIMIT_FILE_SIZE" ? "文件大小超过限制（20 MB）。" : "文件上传请求无效。"
    )
    : error;
  const requestId = getRequestContext()?.requestId ?? "unknown";
  const response = toErrorResponse(mappedError, requestId);
  logger.error("http request failed", {
    errorCode: response.body.code,
    statusCode: response.statusCode,
    errorName: error instanceof Error ? error.name : "UnknownError"
  });
  res.status(response.statusCode).json(response.body);
});

app.listen(config.port, config.host, () => {
  logger.info("mcp server listening", { host: config.host, port: config.port, endpoint: "/mcp" });
});
