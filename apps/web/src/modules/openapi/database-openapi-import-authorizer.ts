import type { TenantContext } from "@mcp/core";
import {
  BusinessConnectionRepository,
  TenantRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import { OpenApiImportServiceError } from "./openapi-import-contracts";

/** 数据库中复核导入权限与连接归属；不接受请求体中的租户或角色声明。 */
export class DatabaseOpenApiImportAuthorizer {
  private readonly tenants: TenantRepository;

  constructor(private readonly database: Database, tenants: TenantRepository = new TenantRepository(database)) {
    this.tenants = tenants;
  }

  async assertImportAllowed(context: TenantContext): Promise<void> {
    const membership = await this.tenants.resolveMembership(context.userId, context.tenantId);
    if (!membership) {
      throw new OpenApiImportServiceError("TENANT_MEMBERSHIP_REQUIRED", 403, "当前用户不是该租户的有效成员");
    }
  }

  /** 导入只能绑定当前租户的 REST/OpenAPI 连接，且连接必须启用。 */
  async verifyConnection(context: TenantContext, connectionId: string): Promise<void> {
    const [connection] = await withTenantContext(this.database, context.tenantId, (tx) =>
      new BusinessConnectionRepository(tx, context.tenantId).getById(connectionId));
    if (!connection) {
      throw new OpenApiImportServiceError("CONNECTION_NOT_FOUND", 404, "导入绑定的连接不存在");
    }
    if (connection.status !== "active") {
      throw new OpenApiImportServiceError("CONNECTION_DISABLED", 409, "导入绑定的连接已停用");
    }
    if (connection.systemType !== "rest" && connection.systemType !== "openapi") {
      throw new OpenApiImportServiceError("CONNECTION_TYPE_INVALID", 409, "导入只能绑定 REST/OpenAPI 连接");
    }
  }
}