import { createHash } from "node:crypto";
import type { ObjectStorage } from "@mcp/core";

/** 迁移对象描述；checksum 必须来自数据库元数据，不能由调用方随意覆盖。 */
export interface MigrationObject {
  readonly fileId: string;
  readonly key: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksumSha256: string;
}

export type MigrationOutcome =
  | "migrated" | "validated" | "deleted" | "source_missing" | "checksum_mismatch"
  | "target_verification_failed" | "too_large" | "failed";

export interface MigrationResult {
  readonly fileId: string;
  readonly key: string;
  readonly outcome: MigrationOutcome;
  readonly errorCode?: string;
}

export interface MigrationInput {
  readonly source: ObjectStorage;
  readonly target: ObjectStorage;
  readonly objects: readonly MigrationObject[];
  readonly dryRun?: boolean;
  readonly maxBytes?: number;
  readonly onProgress?: (result: MigrationResult) => void;
}

/**
 * 对象迁移服务。
 *
 * 每个对象独立校验：读取源对象 → 计算 SHA-256 → 与数据库元数据比对 →
 * 写入目标 → 再次读取目标校验。只有校验成功的结果才是 migrated；调用方
 * 必须完成全部对象校验后才切换读取路径，切换与迁移是两个独立动作。
 */
export class ObjectMigrationService {
  async migrate(input: MigrationInput): Promise<MigrationResult[]> {
    const maxBytes = input.maxBytes ?? 100 * 1024 * 1024;
    const results: MigrationResult[] = [];
    for (const object of input.objects) {
      const result = await this.migrateOne(input, object, maxBytes);
      results.push(result);
      input.onProgress?.(result);
    }
    return results;
  }

  /** 生命周期清理：逐对象删除，源对象缺失视为已删除，便于重试。 */
  async deleteObjects(storage: ObjectStorage, keys: readonly string[]): Promise<MigrationResult[]> {
    const results: MigrationResult[] = [];
    for (const key of keys) {
      try {
        await storage.delete(key);
        results.push({ fileId: key, key, outcome: "deleted" });
      } catch (error) {
        results.push({ fileId: key, key, outcome: "failed", errorCode: errorName(error) });
      }
    }
    return results;
  }

  private async migrateOne(input: MigrationInput, object: MigrationObject, maxBytes: number): Promise<MigrationResult> {
    try {
      const source = await input.source.head(object.key);
      if (!source) return result(object, "source_missing");
      if (source.sizeBytes > maxBytes) return result(object, "too_large");
      const downloaded = await input.source.get(object.key);
      const checksum = sha256(downloaded.body);
      if (checksum !== object.checksumSha256 || checksum !== (source.checksumSha256 ?? checksum)) {
        return result(object, "checksum_mismatch");
      }
      if (input.dryRun) return result(object, "validated");
      const stored = await input.target.put({
        key: object.key, body: downloaded.body, contentType: object.contentType
      });
      if (stored.sizeBytes !== object.sizeBytes || stored.checksumSha256 !== object.checksumSha256) {
        return result(object, "target_verification_failed");
      }
      const readBack = await input.target.get(object.key);
      if (sha256(readBack.body) !== object.checksumSha256) {
        return result(object, "target_verification_failed");
      }
      return result(object, "migrated");
    } catch (error) {
      return { ...result(object, "failed"), errorCode: errorName(error) };
    }
  }
}

function result(object: MigrationObject, outcome: MigrationOutcome): MigrationResult {
  return { fileId: object.fileId, key: object.key, outcome };
}

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

function errorName(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code.slice(0, 80);
  }
  return "STORAGE_MIGRATION_FAILED";
}