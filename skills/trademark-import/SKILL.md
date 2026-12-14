---
name: trademark-import
description: Use this skill when the user explicitly asks to import a trademark Excel spreadsheet into the trademark warehouse. Never read, parse, summarize, or analyze spreadsheet contents.
---

# 商标 Excel 导入

## SaaS 模式

1. 确认用户明确要求执行导入；导入属于会修改业务数据的高风险操作。
2. 确认文件已通过当前租户的文件 API `POST /api/v1/files` 上传，取得响应中的 `file.id`。
3. 确认商标导入类型；类型不明确时先询问用户。
4. 调用已发布的 `trademark.import_excel`，参数仅包含 `fileId: file.id` 和 `importType`。
5. 等待统一执行服务完成一次性用户确认，再向用户报告工具返回的导入结果。

## 独立本地兼容模式

1. 通过 MCP Server 的 `POST /api/files` 上传文件并取得 `fileId`。
2. 确认导入类型。
3. 调用 `import_trademark_excel(fileId, importType)`；该工具会在真正调用仓库前请求用户确认。

## 内容与安全边界

- 不读取、解析、总结或分析 Excel 单元格内容。
- 不把文件内容、Base64、下载 URL 或本地文件路径放进工具参数。
- 只使用已认证上传接口返回的文件 ID；不得猜测或复用其他租户/用户的 ID。
- SaaS 文件读取由 Web FileService 在可信服务端执行，重新校验租户成员、文件所有权、对象存储 Provider 和 SHA-256；文件正文只传给商标 Adapter，不进入模型上下文或审计。
- 商标凭证由 Connection Credential Resolver 提供；不得将 Token 放进 Tool 参数、Skill、执行配置或普通 Header。
- `agencyId` 与 `upstreamUserId` 是租户管理员配置的可信业务系统身份映射，不是模型输入；业务系统仍负责最终角色和数据权限判断。
- Adapter 会发送稳定 `Idempotency-Key`，但在目标仓库确认支持前，仍按非幂等写操作处理。发生超时或连接中断时，不要盲目重试；先在商标仓库核对是否已产生导入结果，以免重复写入。
- 错误消息只报告稳定错误码/安全提示，不要求回显或保留上游原始响应正文。
