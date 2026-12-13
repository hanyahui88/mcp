import {
  TenantRepository,
  UsageRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import { TenantAccessError, TenantService } from "../tenant/tenant-service";
import { tenantActionAllowed } from "../authorization/policy";

/** 已定义的用量指标；后续记录必须复用这些名称，避免统计口径漂移。 */
export const USAGE_METRICS = {
  tools: "tool_calls",
  models: "model_tokens",
  storage: "storage_bytes"
} as const;

export type UsageCategory = keyof typeof USAGE_METRICS;

export interface UsageQuery {
  readonly from?: string;
  readonly to?: string;
  readonly limit?: number;
}

/** 租户用量读取；只返回聚合事实，不返回凭证或上游正文。 */
export class UsageService {
  private readonly tenantService: TenantService;

  constructor(private readonly database: Database, tenants: TenantRepository) {
    this.tenantService = new TenantService(tenants);
  }

  async summary(session: PlatformSession, tenantId: string, query: UsageQuery, requestId: string) {
    return this.read(session, tenantId, requestId, query, undefined);
  }

  async category(
    session: PlatformSession, tenantId: string, category: UsageCategory,
    query: UsageQuery, requestId: string
  ) {
    return this.read(session, tenantId, requestId, query, USAGE_METRICS[category]);
  }

  private async read(
    session: PlatformSession, tenantId: string, requestId: string,
    query: UsageQuery, metric: string | undefined
  ) {
    const { actor } = await this.tenantService.authorize(session, tenantId, requestId);
    if (!tenantActionAllowed(actor.role, "usage.read")) {
      throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    }
    const to = query.to === undefined ? new Date() : parseDate(query.to);
    const from = query.from === undefined
      ? new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000) : parseDate(query.from);
    if (from.getTime() >= to.getTime()) throw new TenantAccessError("VALIDATION_FAILED", 400);
    const items = await withTenantContext(this.database, tenantId, (tx) =>
      new UsageRepository(tx, tenantId).list(from, to, metric, query.limit));
    return { from, to, items };
  }
}

function parseDate(value: string): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TenantAccessError("VALIDATION_FAILED", 400);
  return date;
}