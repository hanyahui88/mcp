import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod/v4";

const execFileAsync = promisify(execFile);
const uploadUrl = process.env.MCP_UPLOAD_URL ?? "http://127.0.0.1:8081/api/files";
const maxFileSizeBytes = Number(process.env.MCP_MAX_FILE_SIZE_BYTES ?? 20 * 1024 * 1024);
const uploadTimeoutMs = Number(process.env.MCP_UPLOAD_TIMEOUT_MS ?? 120_000);

function log(message) {
  // MCP stdio reserves stdout for protocol messages.
  console.error(`[trademark-warehouse-bridge] ${message}`);
}

async function chooseExcelFile() {
  if (process.platform !== "darwin") {
    throw new Error("当前本地文件选择器仅支持 macOS。");
  }

  const script = [
    'try',
    '  set selectedFile to choose file with prompt "选择要上传到商标仓库的 Excel 文件"',
    '  return POSIX path of selectedFile',
    'on error number -128',
    '  return ""',
    'end try'
  ].join("\n");

  const { stdout } = await execFileAsync("/usr/bin/osascript", ["-e", script], {
    timeout: 5 * 60 * 1000,
    maxBuffer: 1024 * 1024
  });
  const selectedPath = stdout.trim();
  if (!selectedPath) {
    throw new Error("已取消文件选择。");
  }
  return selectedPath;
}

function hasExcelSignature(buffer, extension) {
  if (extension === ".xlsx") {
    return buffer.length >= 4
      && buffer[0] === 0x50 && buffer[1] === 0x4b
      && buffer[2] === 0x03 && buffer[3] === 0x04;
  }
  return buffer.length >= 8
    && buffer[0] === 0xd0 && buffer[1] === 0xcf
    && buffer[2] === 0x11 && buffer[3] === 0xe0
    && buffer[4] === 0xa1 && buffer[5] === 0xb1
    && buffer[6] === 0x1a && buffer[7] === 0xe1;
}

async function uploadSelectedExcel() {
  const filePath = await chooseExcelFile();
  const extension = path.extname(filePath).toLowerCase();
  if (extension !== ".xlsx" && extension !== ".xls") {
    throw new Error("仅支持 .xlsx 和 .xls 文件。");
  }

  const fileStat = await stat(filePath);
  if (!fileStat.isFile() || fileStat.size === 0) {
    throw new Error("所选文件为空或不是普通文件。");
  }
  if (fileStat.size > maxFileSizeBytes) {
    throw new Error(`文件超过限制（${Math.floor(maxFileSizeBytes / 1024 / 1024)} MB）。`);
  }

  const bytes = await readFile(filePath);
  if (!hasExcelSignature(bytes, extension)) {
    throw new Error("文件内容与 Excel 格式不匹配，文件可能已损坏。");
  }

  const form = new FormData();
  form.append("file", new Blob([bytes]), path.basename(filePath));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), uploadTimeoutMs);
  try {
    const response = await fetch(uploadUrl, {
      method: "POST",
      body: form,
      signal: controller.signal
    });
    const responseText = await response.text();
    if (!response.ok) {
      throw new Error(`MCP 文件上传接口返回 HTTP ${response.status}: ${responseText.slice(0, 1000)}`);
    }

    let result;
    try {
      result = JSON.parse(responseText);
    } catch {
      throw new Error("上传接口返回的不是有效 JSON。");
    }
    if (!result.fileId) {
      throw new Error("上传接口响应缺少 fileId。");
    }

    return {
      fileId: result.fileId,
      fileName: result.fileName ?? path.basename(filePath),
      sizeBytes: result.sizeBytes ?? fileStat.size,
      expiresAt: result.expiresAt ?? "unknown"
    };
  } finally {
    clearTimeout(timeout);
  }
}

const server = new McpServer({
  name: "trademark-warehouse-local-upload",
  version: "1.0.0"
});

server.registerTool(
  "select_and_upload_excel",
  {
    title: "选择并上传商标 Excel",
    description: "打开 macOS 系统文件选择窗口，让用户选择一个 .xls 或 .xlsx 文件，然后直接以 multipart 上传到本机商标仓库 MCP 服务。不会把文件内容或 Base64 返回给模型。用户明确要求导入商标 Excel，且尚未取得 fileId 时使用。上传成功后将返回的 fileId 交给 trademark-warehouse MCP 服务的 importTrademarkExcel 工具。每次调用都会要求用户在系统窗口中选择文件。",
    inputSchema: {}
  },
  async () => {
    try {
      log("Opening macOS file picker.");
      const result = await uploadSelectedExcel();
      log(`Uploaded ${result.fileName} (${result.sizeBytes} bytes).`);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            success: true,
            message: "Excel 文件已上传到 MCP 服务端临时存储。请使用 fileId 调用商标导入工具。",
            ...result
          }, null, 2)
        }]
      };
    } catch (error) {
      log(error instanceof Error ? error.message : String(error));
      return {
        isError: true,
        content: [{
          type: "text",
          text: error instanceof Error ? error.message : "文件上传失败。"
        }]
      };
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
log("Local upload bridge started.");
