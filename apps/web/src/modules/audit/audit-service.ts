import {
  AuditLogRepository,
  TenantRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import { TenantAccessError, TenantService } from "../tenant/tenant-service";
import { tenantActionAllowed } from "../authorization/policy";

export interface AuditQuery {
  readonly limit?: number;
  readonly action?: string;
  readonly resourceType?: string;
  readonly outcome?: "success" | "denied" | "failure";
  readonly from?: string;
  readonly to?: string;
}

/** 租户审计查询；仅 Owner/Admin 可读取，返回已脱敏的审计事实。 */
export class AuditService {
  private readonly tenantService: TenantService;

  constructor(private readonly database: Database, tenants: TenantRepository) {
    this.tenantService = new TenantService(tenants);
  }

  async list(session: PlatformSession, tenantId: string, query: AuditQuery, requestId: string) {
    const { actor } = await this.tenantService.authorize(session, tenantId, requestId);
    if (!tenantActionAllowed(actor.role, "audit.read")) {
      throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    }
    const from = query.from === undefined ? undefined : parseDate(query.from);
    const to = query.to === undefined ? undefined : parseDate(query.to);
    const items = await withTenantContext(this.database, tenantId, (tx) =>
      new AuditLogRepository(tx, tenantId).listFiltered({
        limit: query.limit, action: query.action, resourceType: query.resourceType,
        outcome: query.outcome, from, to
      }));
    return { items };
  }
}

function parseDate(value: string): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new TenantAccessError("VALIDATION_FAILED", 400);
  }
  return date;
}