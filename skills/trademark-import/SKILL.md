---
name: trademark-import
description: Use this skill when the user asks to import a trademark Excel spreadsheet, especially when an uploaded .xls or .xlsx filename contains 导入商标 (for example 导入商标.xlsx). Follow the trademark warehouse upload-and-import workflow without reading, parsing, summarizing, or analyzing spreadsheet contents.
---

# 商标 Excel 导入

## 适用场景

用户明确要求将 .xls 或 .xlsx 文件导入商标仓库。

## 工作流程

1. 确认用户希望执行导入，而不是分析表格内容。
2. 确认文件已经通过 MCP 文件上传接口 POST /api/files 上传，并取得 fileId。
3. 确认商标导入类型；不明确时先询问用户。
4. 调用 import_trademark_excel(fileId, importType)。
5. 向用户报告后端返回的导入结果。

## 内容边界

- 不读取、解析、总结或分析 Excel 单元格内容。
- 不把文件内容、Base64 或本地文件路径放进工具参数。
- 只使用上传接口返回的文件 ID。
- 导入失败时保留后端错误信息，并提示用户检查导入类型、文件有效期和后端接口状态。
