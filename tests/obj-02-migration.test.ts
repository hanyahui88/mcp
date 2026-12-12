import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LocalObjectStorage } from "../packages/storage/src/local-object-storage.js";
import { ObjectMigrationService } from "../packages/storage/src/migration.js";
import { createStorageMigrationProcessor } from "../workers/src/processors/storage-migration.js";
import type { TaskProcessorContext } from "../workers/src/consumers/task-consumer.js";

const sha = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");

async function withStorages<T>(fn: (source: LocalObjectStorage, target: LocalObjectStorage) => Promise<T>): Promise<T> {
  const sourceDir = await mkdtemp(path.join(os.tmpdir(), "obj02-source-"));
  const targetDir = await mkdtemp(path.join(os.tmpdir(), "obj02-target-"));
  try {
    return await fn(new LocalObjectStorage(sourceDir), new LocalObjectStorage(targetDir));
  } finally {
    await rm(sourceDir, { recursive: true, force: true });
    await rm(targetDir, { recursive: true, force: true });
  }
}

test("OBJ-02 migrates objects only after source and target checksum verification", async () => {
  await withStorages(async (source, target) => {
    const body = Buffer.from("migrate me");
    await source.put({ key: "tenant/file.txt", body, contentType: "text/plain" });
    const object = {
      fileId: "file-1", key: "tenant/file.txt", contentType: "text/plain",
      sizeBytes: body.byteLength, checksumSha256: sha(body)
    };
    const service = new ObjectMigrationService();
    assert.deepEqual(await service.migrate({ source, target, objects: [object] }), [
      { fileId: "file-1", key: "tenant/file.txt", outcome: "migrated" }
    ]);
    assert.equal(Buffer.from((await target.get("tenant/file.txt")).body).toString(), "migrate me");
    assert.equal(Buffer.from((await source.get("tenant/file.txt")).body).toString(), "migrate me");

    // 重复执行幂等：重新读取并覆盖目标。
    assert.equal((await service.migrate({ source, target, objects: [object] }))[0]?.outcome, "migrated");
  });
});

test("OBJ-02 refuses checksum mismatches, missing sources, large objects and dry-run writes", async () => {
  await withStorages(async (source, target) => {
    const body = Buffer.from("abc");
    const big = Buffer.from("abcde");
    await source.put({ key: "a.txt", body, contentType: "text/plain" });
    await source.put({ key: "big.txt", body: big, contentType: "text/plain" });
    const service = new ObjectMigrationService();
    const base = { fileId: "f", key: "a.txt", contentType: "text/plain", sizeBytes: 3 };
    const results = await service.migrate({ source, target, objects: [
      { ...base, checksumSha256: "0".repeat(64) },
      { ...base, fileId: "missing", key: "missing.txt", checksumSha256: sha(body) },
      { ...base, fileId: "large", key: "big.txt", sizeBytes: 5, checksumSha256: sha(big) }
    ], maxBytes: 3 });
    assert.deepEqual(results.map((item) => item.outcome), ["checksum_mismatch", "source_missing", "too_large"]);
    assert.equal(await target.head("a.txt"), null);
    assert.equal((await service.migrate({ source, target, dryRun: true, objects: [
      { ...base, checksumSha256: sha(body) }
    ] }))[0]?.outcome, "validated");
    assert.equal(await target.head("a.txt"), null);
  });
});

test("OBJ-02 lifecycle cleanup is idempotent and reports per-object failures", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "obj02-cleanup-"));
  try {
    const storage = new LocalObjectStorage(directory);
    await storage.put({ key: "old/a.txt", body: Buffer.from("a"), contentType: "text/plain" });
    const service = new ObjectMigrationService();
    assert.deepEqual(await service.deleteObjects(storage, ["old/a.txt"]), [
      { fileId: "old/a.txt", key: "old/a.txt", outcome: "deleted" }
    ]);
    assert.equal(await storage.head("old/a.txt"), null);
    assert.equal((await service.deleteObjects(storage, ["old/a.txt"]))[0]?.outcome, "deleted");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("OBJ-02 worker processor validates task input and never switches the read path", async () => {
  await withStorages(async (source, target) => {
    const body = Buffer.from("task object");
    await source.put({ key: "task.txt", body, contentType: "text/plain" });
    const processor = createStorageMigrationProcessor({ source, target });
    const result = await processor.execute({
      task: {
        input: {
          objects: [{
            fileId: "file-1", key: "task.txt", contentType: "text/plain",
            sizeBytes: body.byteLength, checksumSha256: sha(body)
          }]
        }
      } as unknown as TaskProcessorContext["task"],
      tenant: {} as TaskProcessorContext["tenant"],
      attemptNumber: 1
    });
    assert.deepEqual(result, {
      summary: { migrated: 1 },
      results: [{ fileId: "file-1", key: "task.txt", outcome: "migrated" }]
    });
    await assert.rejects(processor.execute({
      task: { input: { objects: [] } } as unknown as TaskProcessorContext["task"],
      tenant: {} as TaskProcessorContext["tenant"], attemptNumber: 1
    }), (error: unknown) => error instanceof Error && "code" in error && error.code === "TASK_INPUT_INVALID");
  });
});