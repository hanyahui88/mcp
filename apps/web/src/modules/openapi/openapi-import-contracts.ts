import type { TenantContext } from "@mcp/core";

/** OpenAPI 导入服务错误；错误信息不包含文档正文、URL 查询或上游响应。 */
export class OpenApiImportServiceError extends Error {
  constructor(readonly code: string, readonly status: number, message: string = code) {
    super(message);
    this.name = "OpenApiImportServiceError";
  }
}

/**
 * 导入授权端口。
 *
 * 实现必须在每次导入前重新校验租户成员关系，并在绑定连接时确认连接属于
 * 当前租户、已启用且类型允许。URL 拉取仍由服务层经 SEC-01 Connector 完成。
 */
export interface OpenApiImportAuthorizer {
  assertImportAllowed(context: TenantContext): Promise<void>;
  verifyConnection(context: TenantContext, connectionId: string): Promise<void>;
}