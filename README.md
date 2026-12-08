# Trademark Warehouse MCP

基于 Node.js 22、TypeScript 和官方 MCP TypeScript SDK v2 的商标仓库 MCP Server。

## Requirements

- Node.js >= 22
- npm

## Quick start

```bash
npm install
cp .env.example .env
npm run build
npm start
```

默认地址：

- MCP: http://127.0.0.1:8081/mcp
- Upload: http://127.0.0.1:8081/api/files
- Health: http://127.0.0.1:8081/health

## Capabilities

- MCP Tools: ping、import_trademark_excel
- MCP Resource: trademark://import-guide
- MCP Prompt: trademark_excel_import
- Skills over MCP: skills/trademark-import/SKILL.md
- Multipart Excel upload: POST /api/files

Excel 文件由上传接口接收并存放在 MCP 服务端；工具参数只传 fileId，不把表格内容传入模型上下文。真正的 Excel 解析和数据入库仍由商标仓库业务 API 完成。

## Configuration

复制 .env.example 为 .env，按实际环境修改仓库 API 地址、multipart 字段、文件大小和临时存储配置。

完整说明见 [docs/MCP_GUIDE.md](docs/MCP_GUIDE.md)。
