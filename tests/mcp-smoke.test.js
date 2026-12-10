import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";
import { createMcpServer } from "../apps/mcp-server/dist/mcp-server.js";
import { discoverSkills } from "../dist/skills/runtime.js";

const skills = await loadSkills(new URL("../skills", import.meta.url).pathname);
let warehouseImportCount = 0;
let confirmationAction = "accept";
const dependencies = {
  fileStorage: {
    async get(fileId) {
      assert.equal(fileId, "123e4567-e89b-42d3-a456-426614174000");
      return { file: { originalName: "sample.xlsx" }, bytes: Buffer.from("private spreadsheet bytes") };
    }
  },
  tokenStorage: { async hasToken() { return true; } },
  warehouseImportClient: {
    async importExcel(fileName, bytes, importType) {
      warehouseImportCount++;
      assert.equal(fileName, "sample.xlsx");
      assert.equal(bytes.toString(), "private spreadsheet bytes");
      assert.equal(importType, "中圆商标");
      return "模拟导入成功";
    }
  }
};

const handler = createMcpHandler(() => createMcpServer(skills, dependencies));
const app = express();
app.use(express.json());
const nodeMcpHandler = toNodeHandler(handler);
app.all("/mcp", (req, res) => void nodeMcpHandler(req, res, req.body));

const httpServer = app.listen(0, "127.0.0.1");
await once(httpServer, "listening");
const address = httpServer.address();
assert.ok(address && typeof address === "object");

const client = new Client(
  { name: "trademark-warehouse-smoke-test", version: "1.0.0" },
  { capabilities: { elicitation: { form: {}, url: {} } }, versionNegotiation: { mode: "auto" } }
);
client.setRequestHandler("elicitation/create", async (request) => {
  assert.equal(request.params.mode, "form");
  assert.match(request.params.message, /确认/);
  return confirmationAction === "accept"
    ? { action: "accept", content: { confirm: true } }
    : { action: confirmationAction };
});

const transport = new StreamableHTTPClientTransport(
  new URL(`http://127.0.0.1:${address.port}/mcp`)
);

try {
  await client.connect(transport);

  // 验证官方 Skills 扩展能力已协商成功，而不只是本地 loadSkills() 没有报错。
  const skillsClient = new SkillsClient(client);
  assert.equal(skillsClient.supported, true, "服务端必须声明 MCP Skills 扩展能力");
  const skillListing = await skillsClient.list();
  const trademarkSkill = skillListing.skills.find((skill) => skill.frontmatter.name === "trademark-import");
  assert.ok(trademarkSkill, "skills/list 必须返回 trademark-import");
  const skillFile = await skillsClient.read(trademarkSkill);
  assert.equal(skillFile.verified, true, "SDK 必须验证 Skill 文件大小和摘要");
  assert.match(skillFile.text, /不读取、解析、总结或分析 Excel 单元格内容/);

  // 验证 Runtime 的加载入口复用官方 SkillsClient，且只向模型层返回已校验的文本。
  const runtimeSkills = await discoverSkills(client);
  assert.ok(runtimeSkills.some((skill) => skill.name === "trademark-import" && skill.verified));


  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "ping"));
  assert.ok(tools.some((tool) => tool.name === "import_trademark_excel"));

  const ping = await client.callTool({ name: "ping", arguments: {} });
  assert.equal(ping.isError, undefined);
  assert.match(ping.content[0].text, /运行正常/);

  const { resources } = await client.listResources();
  assert.ok(resources.some((resource) => resource.uri === "trademark://import-guide"));

  const { prompts } = await client.listPrompts();
  assert.ok(prompts.some((prompt) => prompt.name === "trademark_excel_import"));

  // Verify the Prompt accepts its typed argument and returns the expected workflow instructions.
  const prompt = await client.getPrompt({
    name: "trademark_excel_import",
    arguments: { importType: "中圆商标" }
  });
  assert.match(prompt.messages[0].content.text, /中圆商标/);
  assert.match(prompt.messages[0].content.text, /不要要求模型读取或总结 Excel 内容/);

  const progressUpdates = [];
  const imported = await client.callTool({
    name: "import_trademark_excel",
    arguments: {
      fileId: "123e4567-e89b-42d3-a456-426614174000",
      importType: "中圆商标"
    }
  }, { onprogress: (progress) => progressUpdates.push(progress) });
  assert.equal(imported.isError, undefined);
  assert.match(imported.content[0].text, /模拟导入成功/);
  assert.equal(warehouseImportCount, 1);
  assert.deepEqual([...new Set(progressUpdates.map((item) => item.progress))], [1, 2, 3]);

  confirmationAction = "decline";
  const declined = await client.callTool({
    name: "import_trademark_excel",
    arguments: {
      fileId: "123e4567-e89b-42d3-a456-426614174000",
      importType: "中圆商标"
    }
  });
  assert.match(declined.content[0].text, /取消/);
  assert.equal(warehouseImportCount, 1, "declined confirmation must not call the warehouse API");
} finally {
  await client.close().catch(() => undefined);
  httpServer.closeAllConnections();
  await new Promise((resolve, reject) => {
    httpServer.close((error) => error ? reject(error) : resolve());
  });
}
