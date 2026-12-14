import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import { createDatabase, runMigrations, sql, TenantRepository, type Database } from "../packages/database/src/index.js";
import { createTenantContext } from "../packages/core/src/index.js";
import type { ObjectStorage, PutObjectInput, StoredObject } from "../packages/core/src/ports/object-storage.js";
import { FileService } from "../apps/web/src/modules/files/file-service.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

class FakeObjectStorage implements ObjectStorage {
  readonly provider = "s3" as const;
  readonly bucket = "test-bucket";
  readonly objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  failDelete = false;

  async put(input: PutObjectInput): Promise<StoredObject> {
    this.objects.set(input.key, { bytes: input.body, contentType: input.contentType });
    return { key: input.key, sizeBytes: input.body.byteLength, contentType: input.contentType };
  }
  async get(key: string) {
    const object = this.objects.get(key);
    if (!object) throw new Error("not found");
    return { body: object.bytes, object: {
      key, sizeBytes: object.bytes.byteLength, contentType: object.contentType
    } };
  }
  async delete(key: string): Promise<void> {
    if (this.failDelete) throw new Error("object storage unavailable");
    this.objects.delete(key);
  }
  async head(key: string): Promise<StoredObject | null> {
    const object = this.objects.get(key);
    return object ? { key, sizeBytes: object.bytes.byteLength, contentType: object.contentType } : null;
  }
  async signedDownloadUrl(key: string, expiresInSeconds: number): Promise<string> {
    return `https://files.example.test/${key}?expires=${expiresInSeconds}`;
  }
}

const sessionFor = (userId: string) => ({
  sessionId: randomUUID(), userId, issuer: "https://issuer.example.test",
  subject: `subject-${userId}`, displayName: "File User", emailSnapshot: null,
  expiresAt: new Date(Date.now() + 60_000)
});

const contextFor = (session: ReturnType<typeof sessionFor>, tenantId: string, requestId: string) =>
  createTenantContext({
    tenantId, userId: session.userId, issuer: session.issuer,
    platformSubject: session.subject, scopes: [], requestId,
    expiresAt: session.expiresAt.getTime()
  });

/** API-03 文件：上传、元数据、短期下载 URL、删除与成员可见性。 */
test("API-03 stores tenant files with object metadata and signed download URLs", {
  skip: !databaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `api03_files_${process.pid}`;
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const tenantId = randomUUID();
  const storage = new FakeObjectStorage();

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await seed(connection.db, { ownerId, memberId, tenantId });

    const service = new FileService(connection.db, new TenantRepository(connection.db), storage);
    const owner = sessionFor(ownerId);
    const member = sessionFor(memberId);
    const body = new TextEncoder().encode("trademark-import-data");

    const file = await service.upload(owner, tenantId, {
      body, filename: "import.csv", contentType: "text/csv"
    }, "req-upload");
    assert.equal(file.sizeBytes, body.byteLength);
    assert.equal(file.checksumSha256.length, 64);
    assert.equal(storage.objects.size, 1);
    const ownerContext = contextFor(owner, tenantId, "req-owner-read");
    const memberContext = contextFor(member, tenantId, "req-member-read");
    const ownerRead = await service.readForContext(ownerContext, file.id);
    assert.deepEqual(ownerRead.bytes, Buffer.from(body));
    await assert.rejects(service.readForContext(ownerContext, file.id, 1),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "FILE_TOO_LARGE");
    const stored = storage.objects.get(file.objectKey);
    assert.ok(stored);
    storage.objects.set(file.objectKey, { ...stored, bytes: new TextEncoder().encode("tampered") });
    await assert.rejects(service.readForContext(ownerContext, file.id),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "FILE_INTEGRITY_FAILED");
    storage.objects.set(file.objectKey, stored);
    await assert.rejects(service.readForContext(memberContext, file.id),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "FILE_NOT_FOUND");

    // 同一租户成员可读取元数据并获取短期 URL；不返回永久 URL。
    const visible = await service.get(member, tenantId, file.id, "req-get");
    assert.equal(visible.originalFilename, "import.csv");
    const download = await service.downloadUrl(member, tenantId, file.id, "req-download");
    assert.match(download.url, /^https:\/\/files\.example\.test\//);
    assert.ok(download.expiresAt.getTime() > Date.now());

    // 其他成员的个人文件不可见，Member 不能删除他人文件。
    const personal = await service.upload(member, tenantId, {
      body, filename: "private.txt", contentType: "text/plain"
    }, "req-personal");
    const memberRead = await service.readForContext(contextFor(member, tenantId, "req-member-own-read"), personal.id);
    assert.deepEqual(memberRead.bytes, Buffer.from(body));
    // 租户成员可读取文件元数据；删除只允许文件所有者或 Owner/Admin。
    const ownerView = await service.get(owner, tenantId, personal.id, "req-owner-get");
    assert.equal(ownerView.originalFilename, "private.txt");
    await assert.rejects(service.delete(member, tenantId, file.id, "req-member-delete"),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "FILE_NOT_FOUND");
    await service.delete(owner, tenantId, personal.id, "req-owner-delete");
    assert.equal(storage.objects.size, 1);

    // 对象删除失败时元数据已标记 deleted，不会留下指向已删对象的可用记录。
    storage.failDelete = true;
    const orphan = await service.upload(owner, tenantId, {
      body, filename: "orphan.txt", contentType: "text/plain"
    }, "req-orphan");
    await assert.rejects(service.delete(owner, tenantId, orphan.id, "req-orphan-delete"));
    const [orphanRow] = await connection.db.execute(
      sql`select status from stored_files where id = ${orphan.id}`);
    assert.equal(orphanRow?.status, "deleted");
    storage.failDelete = false;

    // 历史对象属于其他 Provider 时拒绝用当前适配器签名，避免生成必然失效的 URL。
    const legacyFileId = randomUUID();
    await connection.db.execute(sql`insert into stored_files
      (id, tenant_id, owner_user_id, storage_provider, bucket, object_key, original_filename,
       content_type, size_bytes, checksum_sha256, status)
      values (${legacyFileId}, ${tenantId}, ${ownerId}, 'oss', 'legacy', 'legacy/key',
        'legacy.txt', 'text/plain', 1, ${"a".repeat(64)}, 'available')`);
    await assert.rejects(
      service.downloadUrl(owner, tenantId, legacyFileId, "req-legacy-download"),
      (error: unknown) => error instanceof Error && "code" in error &&
        error.code === "STORAGE_PROVIDER_MISMATCH"
    );
    const [deleted] = await connection.db.execute(
      sql`select status from stored_files where id = ${personal.id}`);
    assert.equal(deleted?.status, "deleted");

    // 上传参数校验：空文件与非法类型被拒绝，且不产生元数据。
    await assert.rejects(service.upload(owner, tenantId, {
      body: new Uint8Array(), filename: "empty.txt", contentType: "text/plain"
    }, "req-empty"), (error: unknown) => error instanceof Error && "code" in error &&
      error.code === "VALIDATION_FAILED");
    await assert.rejects(service.upload(owner, tenantId, {
      body, filename: "x.txt", contentType: "not a mime"
    }, "req-mime"), (error: unknown) => error instanceof Error && "code" in error &&
      error.code === "VALIDATION_FAILED");
    await connection.db.execute(sql`insert into quota_policies
      (tenant_id, metric, period, limit_value, hard_limit, enabled)
      values (${tenantId}, 'storage_bytes', 'month', 1, true, true)`);
    await assert.rejects(service.upload(owner, tenantId, {
      body, filename: "over-quota.txt", contentType: "text/plain"
    }, "req-quota"), (error: unknown) => error instanceof Error && "code" in error &&
      error.code === "STORAGE_QUOTA_EXCEEDED");
    assert.equal(storage.objects.size, 2); // 原文件 + 删除失败的孤儿对象
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});

async function seed(database: Database, ids: {
  ownerId: string; memberId: string; tenantId: string;
}): Promise<void> {
  await database.execute(sql`insert into users (id, display_name) values
    (${ids.ownerId}, 'File Owner'), (${ids.memberId}, 'File Member')`);
  await database.execute(sql`insert into tenants (id, name, slug, created_by)
    values (${ids.tenantId}, 'Files', ${`api03-files-${process.pid}`}, ${ids.ownerId})`);
  await database.execute(sql`insert into tenant_members (tenant_id, user_id, role, status, joined_at) values
    (${ids.tenantId}, ${ids.ownerId}, 'owner', 'active', now()),
    (${ids.tenantId}, ${ids.memberId}, 'member', 'active', now())`);
}