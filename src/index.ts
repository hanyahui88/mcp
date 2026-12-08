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
import { fileStorage } from "./file-storage.js";
import { createMcpServer } from "./mcp-server.js";

await fileStorage.initialize();
fileStorage.startCleanup();

const app = createMcpExpressApp(
  config.host === "127.0.0.1" || config.host === "localhost"
    ? undefined
    : { host: config.host, allowedHosts: config.allowedHosts }
);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.upload.maxFileSizeBytes, files: 1 }
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "trademark-warehouse-mcp", runtime: "node" });
});

app.post("/api/files", upload.single("file"), async (req, res, next) => {
  try {
    if (!req.file) {
      res.status(400).json({ message: "缺少 file 文件字段。" });
      return;
    }
    const result = await fileStorage.store(req.file.originalname, req.file.buffer);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

const skillsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills");
const skills = await loadSkills(skillsDirectory);
const mcpHandler = createMcpHandler(() => createMcpServer(skills));
const nodeMcpHandler = toNodeHandler(mcpHandler);
// createMcpExpressApp already runs express.json(); pass the parsed body because the request stream is consumed.
app.all("/mcp", (req, res) => void nodeMcpHandler(req, res, req.body));

app.use((
  error: unknown,
  _req: express.Request,
  res: express.Response,
  _next: express.NextFunction
) => {
  if (error instanceof multer.MulterError) {
    res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
      message: error.code === "LIMIT_FILE_SIZE" ? "文件大小超过限制（20 MB）。" : "文件上传请求无效。"
    });
    return;
  }
  const message = error instanceof Error ? error.message : "文件上传失败。";
  res.status(400).json({ message });
});

app.listen(config.port, config.host, () => {
  console.error("trademark-warehouse-mcp listening on http://" + config.host + ":" + config.port + "; MCP endpoint /mcp");
});
