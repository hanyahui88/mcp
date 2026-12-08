import { McpServer } from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import * as z from "zod/v4";
import { fileStorage } from "./file-storage.js";
import { warehouseImportClient } from "./warehouse-client.js";

export function createMcpServer(skills: SkillCatalog): McpServer {
  const server = new McpServer({ name: "trademark-warehouse-mcp", version: "2.0.0" });
  skills.attach(server);

  server.registerTool("ping", {
    title: "检查商标仓库 MCP 服务",
    description: "检查 MCP 服务是否正常运行。",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false }
  }, async () => ({
    content: [{ type: "text", text: "商标仓库 MCP 服务运行正常。" }]
  }));

  server.registerTool("import_trademark_excel", {
    title: "导入商标 Excel",
    description: "将已上传到 MCP 服务端的 Excel 文件导入商标仓库。必须先通过 POST /api/files 上传文件并取得 fileId；本工具只接收 fileId 和导入类型，不接收、解析或返回 Excel 内容。仅在用户明确要求导入时调用。",
    inputSchema: z.strictObject({
      fileId: z.string().uuid().describe("POST /api/files 返回的文件 ID"),
      importType: z.string().trim().min(1).max(100).describe("商标导入类型，例如：中圆商标")
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }, async ({ fileId, importType }, ctx) => {
    const { file, bytes } = await fileStorage.get(fileId);
    const result = await warehouseImportClient.importExcel(file.originalName, bytes, importType, ctx.mcpReq.signal);
    return { content: [{ type: "text", text: result }] };
  });

  server.registerResource("trademark-import-guide", "trademark://import-guide", {
    title: "商标 Excel 导入说明",
    description: "商标仓库 Excel 文件上传和导入流程、约束及恢复方式。",
    mimeType: "text/markdown"
  }, async (uri) => ({
    contents: [{
      uri: uri.href,
      mimeType: "text/markdown",
      text: [
        "# 商标 Excel 导入", "",
        "1. 使用 POST /api/files，以 multipart/form-data 的 file 字段上传 .xls 或 .xlsx。",
        "2. 上传成功后取得 fileId。",
        "3. 调用 import_trademark_excel(fileId, importType)。",
        "4. MCP 服务将文件转发给商标仓库后端；Excel 内容不会作为工具参数发送给模型。",
        "", "文件默认最大 20 MiB，有效期 2 小时。服务重启会使内存中的 fileId 失效。"
      ].join("\n")
    }]
  }));

  server.registerPrompt("trademark_excel_import", {
    title: "商标 Excel 导入工作流",
    description: "引导用户按顺序上传并导入商标 Excel，不读取或分析文件内容。",
    argsSchema: { importType: z.string().min(1).describe("商标导入类型") }
  }, async ({ importType }) => ({
    messages: [{
      role: "user",
      content: {
        type: "text",
        text: "请按商标仓库导入流程处理。先确认用户已上传 Excel 并取得 fileId，再调用 import_trademark_excel。导入类型为：" + importType + "。不要要求模型读取或总结 Excel 内容。"
      }
    }]
  }));

  return server;
}
