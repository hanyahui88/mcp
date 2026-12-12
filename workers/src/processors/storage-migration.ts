import type { ObjectStorage } from "@mcp/core";
import { ObjectMigrationService, type MigrationObject, type MigrationResult } from "@mcp/storage";
import type { TaskProcessor, TaskProcessorContext } from "../consumers/task-consumer.js";

const MAX_OBJECTS_PER_TASK = 1000;

export interface StorageMigrationProcessorOptions {
  readonly source: ObjectStorage;
  readonly target: ObjectStorage;
  readonly maxBytes?: number;
}

interface MigrationTaskInput {
  readonly objects: readonly MigrationObject[];
  readonly dryRun?: boolean;
}

/**
 * 对象迁移任务处理器。
 *
 * 只复制并校验对象，不更新数据库读取路径、不删除源对象；切换读取 Provider
 * 和回滚窗口必须由独立运维流程执行。任务可重复执行，已迁移对象会重新校验。
 */
export function createStorageMigrationProcessor(
  options: StorageMigrationProcessorOptions
): TaskProcessor {
  const service = new ObjectMigrationService();
  return {
    async execute(context: TaskProcessorContext) {
      const input = parseInput(context.task.input);
      const results = await service.migrate({
        source: options.source, target: options.target,
        objects: input.objects, dryRun: input.dryRun === true,
        ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {})
      });
      return summarize(results);
    }
  };
}

function parseInput(value: unknown): MigrationTaskInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const input = value as Record<string, unknown>;
  if (!Array.isArray(input.objects) || input.objects.length === 0 || input.objects.length > MAX_OBJECTS_PER_TASK) {
    invalid();
  }
  const objects: MigrationObject[] = input.objects.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) invalid();
    const object = item as Record<string, unknown>;
    if (typeof object.fileId !== "string" || typeof object.key !== "string" ||
        typeof object.contentType !== "string" || typeof object.checksumSha256 !== "string" ||
        !/^[0-9a-f]{64}$/.test(object.checksumSha256) ||
        !Number.isInteger(object.sizeBytes) || Number(object.sizeBytes) < 0) invalid();
    return {
      fileId: object.fileId, key: object.key, contentType: object.contentType,
      sizeBytes: Number(object.sizeBytes), checksumSha256: object.checksumSha256
    };
  });
  if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") invalid();
  return { objects, ...(typeof input.dryRun === "boolean" ? { dryRun: input.dryRun } : {}) };
}

function invalid(): never {
  throw Object.assign(new Error("invalid migration input"), { code: "TASK_INPUT_INVALID" });
}

function summarize(results: readonly MigrationResult[]) {
  const summary: Record<string, number> = {};
  for (const result of results) summary[result.outcome] = (summary[result.outcome] ?? 0) + 1;
  return { summary, results };
}