import { and, asc, eq, gt } from "drizzle-orm";
import { createDatabase, tenants, type DatabaseConnection } from "@mcp/database";
import { logger } from "@mcp/observability";
import { reclaimStaleToolExecutionTasks } from "./stale-task-reclaimer.js";

function integerSetting(
  explicit: number | undefined,
  envName: string,
  fallback: number,
  minimum: number,
  maximum: number
): number {
  const raw = explicit ?? (process.env[envName] === undefined ? fallback : Number(process.env[envName]));
  if (!Number.isSafeInteger(raw) || raw < minimum || raw > maximum) {
    throw new Error(`${envName} must be an integer between ${minimum} and ${maximum}`);
  }
  return raw;
}

export interface StaleTaskReclaimerSweepOptions {
  /** 跨租户目录连接；必须是只对 tenants(id,status) 有 SELECT 权限的专用账号。 */
  tenantDirectoryDatabase: DatabaseConnection;
  /** 普通业务数据库连接；回收每个租户时都通过 withTenantContext 建立 RLS 上下文。 */
  businessDatabase: DatabaseConnection;
  staleBefore: Date;
  tenantPageSize?: number;
  tenantConcurrency?: number;
  taskLimitPerTenant?: number;
  /** 仅用于确定性测试；生产默认调用正式的 TenantContext 回收器。 */
  reclaimTenant?: (input: {
    tenantId: string;
    staleBefore: Date;
    limit: number;
    database: DatabaseConnection;
  }) => Promise<{ scanned: number; requeued: number; interrupted: number }>;
}

/** 扫描活跃租户并在每个租户独立建立 TenantContext；目录账号不触碰任务表。 */
export async function runStaleTaskReclaimerSweep(options: StaleTaskReclaimerSweepOptions) {
  const tenantPageSize = options.tenantPageSize ?? 250;
  const tenantConcurrency = options.tenantConcurrency ?? 5;
  const taskLimitPerTenant = options.taskLimitPerTenant ?? 100;
  if (!Number.isSafeInteger(tenantPageSize) || tenantPageSize < 1 || tenantPageSize > 1_000) {
    throw new Error("STALE_TASK_TENANT_PAGE_SIZE_INVALID");
  }
  if (!Number.isSafeInteger(tenantConcurrency) || tenantConcurrency < 1 || tenantConcurrency > 50) {
    throw new Error("STALE_TASK_TENANT_CONCURRENCY_INVALID");
  }
  if (!Number.isSafeInteger(taskLimitPerTenant) || taskLimitPerTenant < 1 || taskLimitPerTenant > 500) {
    throw new Error("STALE_TASK_LIMIT_PER_TENANT_INVALID");
  }

  const totals = {
    tenantsScanned: 0,
    tasksScanned: 0,
    requeued: 0,
    interrupted: 0,
    failedTenants: 0
  };
  let cursor: string | undefined;
  const reclaimTenant = options.reclaimTenant ?? reclaimStaleToolExecutionTasks;

  while (true) {
    const predicates = [eq(tenants.status, "active")];
    if (cursor) predicates.push(gt(tenants.id, cursor));
    const page = await options.tenantDirectoryDatabase.db
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(...predicates))
      .orderBy(asc(tenants.id))
      .limit(tenantPageSize);
    if (page.length === 0) break;
    cursor = page[page.length - 1]!.id;

    let next = 0;
    const workers = Array.from({ length: Math.min(tenantConcurrency, page.length) }, async () => {
      while (next < page.length) {
        const index = next++;
        const tenantId = page[index]!.id;
        totals.tenantsScanned += 1;
        try {
          const result = await reclaimTenant({
            tenantId,
            staleBefore: options.staleBefore,
            limit: taskLimitPerTenant,
            database: options.businessDatabase
          });
          totals.tasksScanned += result.scanned;
          totals.requeued += result.requeued;
          totals.interrupted += result.interrupted;
        } catch (error) {
          totals.failedTenants += 1;
          logger.error("stale task tenant sweep failed", {
            tenantId,
            errorName: error instanceof Error ? error.name : "UnknownError"
          });
        }
      }
    });
    await Promise.all(workers);
    if (page.length < tenantPageSize) break;
  }

  logger.info("stale task reclaimer sweep completed", totals);
  return totals;
}

/**
 * 独立 stale-task 调度器。
 * TENANT_SCHEDULER_DATABASE_URL 只用于发现活跃租户；
 * DATABASE_URL 只用于在每个租户内执行 RLS 保护的回收。
 */
export async function startStaleTaskReclaimerScheduler(options: {
  tenantDirectoryDatabaseUrl?: string;
  databaseUrl?: string;
  pollIntervalMs?: number;
  staleAfterMs?: number;
  tenantPageSize?: number;
  tenantConcurrency?: number;
  taskLimitPerTenant?: number;
} = {}) {
  const tenantDirectoryDatabaseUrl =
    options.tenantDirectoryDatabaseUrl ?? process.env.TENANT_SCHEDULER_DATABASE_URL;
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!tenantDirectoryDatabaseUrl) {
    throw new Error("TENANT_SCHEDULER_DATABASE_URL is required for stale task scheduler");
  }
  if (!databaseUrl) throw new Error("DATABASE_URL is required for stale task scheduler");

  const pollIntervalMs = integerSetting(options.pollIntervalMs, "STALE_TASK_RECLAIMER_POLL_INTERVAL_MS", 60_000, 5_000, 300_000);
  const staleAfterMs = integerSetting(options.staleAfterMs, "STALE_TASK_RECLAIMER_STALE_AFTER_MS", 5 * 60_000, 60_000, 3_600_000);
  const tenantPageSize = integerSetting(options.tenantPageSize, "STALE_TASK_TENANT_PAGE_SIZE", 250, 1, 1_000);
  const tenantConcurrency = integerSetting(options.tenantConcurrency, "STALE_TASK_TENANT_CONCURRENCY", 5, 1, 50);
  const taskLimitPerTenant = integerSetting(options.taskLimitPerTenant, "STALE_TASK_LIMIT_PER_TENANT", 100, 1, 500);

  const tenantDirectoryDatabase = createDatabase({
    ...process.env,
    DATABASE_URL: tenantDirectoryDatabaseUrl,
    DB_POOL_MAX: "2"
  });
  let businessDatabase: DatabaseConnection;
  try {
    businessDatabase = createDatabase({
      ...process.env,
      DATABASE_URL: databaseUrl,
      DB_POOL_MAX: String(Math.min(20, tenantConcurrency + 2))
    });
  } catch (error) {
    await tenantDirectoryDatabase.close();
    throw error;
  }

  let stopped = false;
  let loop: Promise<void>;
  let wake: (() => void) | undefined;

  const wait = (milliseconds: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      wake = undefined;
      resolve();
    }, milliseconds);
    wake = () => {
      clearTimeout(timer);
      wake = undefined;
      resolve();
    };
  });

  async function run() {
    while (!stopped) {
      try {
        await runStaleTaskReclaimerSweep({
          tenantDirectoryDatabase,
          businessDatabase,
          staleBefore: new Date(Date.now() - staleAfterMs),
          tenantPageSize,
          tenantConcurrency,
          taskLimitPerTenant
        });
      } catch (error) {
        logger.error("stale task reclaimer sweep failed", {
          errorName: error instanceof Error ? error.name : "UnknownError"
        });
      }
      if (!stopped) await wait(pollIntervalMs);
    }
  }

  loop = run();
  logger.info("stale task reclaimer scheduler started", {
    pollIntervalMs,
    staleAfterMs,
    tenantConcurrency
  });

  return {
    close: async () => {
      stopped = true;
      wake?.();
      await loop;
      await businessDatabase.close();
      await tenantDirectoryDatabase.close();
      logger.info("stale task reclaimer scheduler stopped");
    }
  };
}
