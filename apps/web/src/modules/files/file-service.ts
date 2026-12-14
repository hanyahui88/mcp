import { createHash, randomUUID } from "node:crypto";
import { assertTenantContextActive, type ObjectStorage, type TenantContext } from "@mcp/core";
import {
  FileRepository,
  QuotaRepository,
  type TenantRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import { TenantAccessError, TenantService } from "../tenant/tenant-service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** 单个文件上限；更大文件应走后续分段上传能力。 */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const SAFE_CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const DOWNLOAD_TTL_SECONDS = 300;

export interface FileUploadInput {
  readonly body: Uint8Array;
  readonly filename: string;
  readonly contentType: string;
  readonly taskId?: string;
}

/** 租户文件：对象存储只保存二进制，数据库只保存最小元数据。 */
export class FileService {
  private readonly tenantService: TenantService;

  constructor(
    private readonly database: Database,
    tenants: TenantRepository,
    private readonly storage: ObjectStorage
  ) {
    this.tenantService = new TenantService(tenants);
  }

  private requireStorageProvider(): "oss" | "s3" | "r2" {
    // stored_files 约束只允许真实对象存储 Provider；Local Adapter 仅用于测试注入。
    if (this.storage.provider === "local") return "s3";
    return this.storage.provider;
  }

  async upload(
    session: PlatformSession, tenantId: string, input: FileUploadInput, requestId: string
  ) {
    const { actor } = await this.tenantService.authorize(session, tenantId, requestId);
    validateUpload(input);
    if (input.taskId !== undefined && !UUID.test(input.taskId)) {
      throw new TenantAccessError("VALIDATION_FAILED", 400);
    }
    const { usedBytes, quotaLimit } = await withTenantContext(this.database, tenantId, async (tx) => {
      const [total] = await new FileRepository(tx, tenantId).totalBytes();
      const quota = (await new QuotaRepository(tx, tenantId).list())
        .find((item) => item.metric === "storage_bytes" && item.enabled && item.hardLimit);
      return { usedBytes: Number(total?.total ?? 0), quotaLimit: quota?.limitValue ?? null };
    });
    if (quotaLimit !== null && usedBytes + input.body.byteLength > quotaLimit) {
      throw new TenantAccessError("STORAGE_QUOTA_EXCEEDED", 413);
    }
    const key = `tenants/${tenantId}/${randomUUID()}`;
    const checksumSha256 = createHash("sha256").update(input.body).digest("hex");
    // 对象写入在数据库事务外完成；失败时不留下元数据。
    await this.storage.put({
      key, body: input.body, contentType: input.contentType,
      metadata: { tenantId, checksumSha256 }
    });
    try {
      const [record] = await withTenantContext(this.database, tenantId, (tx) =>
        new FileRepository(tx, tenantId).create({
          ownerUserId: actor.userId, taskId: input.taskId ?? null,
          storageProvider: this.requireStorageProvider(), bucket: bucketOf(this.storage),
          objectKey: key, originalFilename: input.filename.trim(),
          contentType: input.contentType, sizeBytes: input.body.byteLength,
          checksumSha256, status: "available"
        }));
      if (!record) throw new Error("file metadata insert returned no row");
      return publicFile(record as unknown as Record<string, unknown>);
    } catch (error) {
      // 补偿：元数据写入失败时删除已上传对象，避免孤儿对象。
      await this.storage.delete(key).catch(() => undefined);
      throw error;
    }
  }

  async get(session: PlatformSession, tenantId: string, fileId: string, requestId: string) {
    if (!UUID.test(fileId)) throw new TenantAccessError("VALIDATION_FAILED", 400);
    await this.tenantService.authorize(session, tenantId, requestId);
    const [record] = await withTenantContext(this.database, tenantId, (tx) =>
      new FileRepository(tx, tenantId).getById(fileId));
    if (!record || record.status === "deleted") throw new TenantAccessError("FILE_NOT_FOUND", 404);
    return publicFile(record as unknown as Record<string, unknown>);
  }

  /**
   * 统一工具执行的内部文件读取入口。
   * 重新校验租户成员、文件所有权、Provider、大小和 SHA-256；
   * 文件正文只在服务端 Adapter 生命周期内使用，不进入 MCP 参数或模型上下文。
   */
  async readForContext(context: TenantContext, fileId: string, maxBytes = MAX_FILE_BYTES): Promise<{
    file: { originalName: string; contentType: string; sizeBytes: number };
    bytes: Buffer;
  }> {
    assertTenantContextActive(context);
    if (!UUID.test(fileId) || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_FILE_BYTES) {
      throw new TenantAccessError("VALIDATION_FAILED", 400);
    }
    const session: PlatformSession = {
      sessionId: context.requestId,
      userId: context.userId,
      issuer: context.issuer,
      subject: context.platformSubject,
      displayName: "",
      emailSnapshot: null,
      expiresAt: new Date(context.expiresAt)
    };
    const { actor } = await this.tenantService.authorize(session, context.tenantId, context.requestId);
    const [record] = await withTenantContext(this.database, context.tenantId, (tx) =>
      new FileRepository(tx, context.tenantId).getById(fileId));
    if (!record || record.status !== "available") throw new TenantAccessError("FILE_NOT_FOUND", 404);
    assertVisible(actor, record);
    if (record.storageProvider !== this.requireStorageProvider()) {
      throw new TenantAccessError("STORAGE_PROVIDER_MISMATCH", 409);
    }
    if (record.sizeBytes <= 0 || record.sizeBytes > MAX_FILE_BYTES) {
      throw new TenantAccessError("FILE_SIZE_INVALID", 422);
    }
    if (record.sizeBytes > maxBytes) {
      throw new TenantAccessError("FILE_TOO_LARGE", 413);
    }
    const stored = await this.storage.get(record.objectKey);
    const bytes = Buffer.from(stored.body);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (stored.object.key !== record.objectKey || stored.object.sizeBytes !== record.sizeBytes ||
        bytes.byteLength !== record.sizeBytes || checksum !== record.checksumSha256) {
      throw new TenantAccessError("FILE_INTEGRITY_FAILED", 422);
    }
    return {
      file: {
        originalName: record.originalFilename,
        contentType: record.contentType,
        sizeBytes: bytes.byteLength
      },
      bytes
    };
  }

  /** 短期下载 URL；每次请求都重新校验租户成员与文件归属。 */
  async downloadUrl(session: PlatformSession, tenantId: string, fileId: string, requestId: string) {
    const file = await this.get(session, tenantId, fileId, requestId);
    if (file.storageProvider !== this.requireStorageProvider()) {
      throw new TenantAccessError("STORAGE_PROVIDER_MISMATCH", 409);
    }
    const url = await this.storage.signedDownloadUrl(file.objectKey, DOWNLOAD_TTL_SECONDS);
    return { url, expiresAt: new Date(Date.now() + DOWNLOAD_TTL_SECONDS * 1000) };
  }

  /** 先删对象再标记元数据；对象删除失败时不改变数据库状态。 */
  async delete(session: PlatformSession, tenantId: string, fileId: string, requestId: string) {
    if (!UUID.test(fileId)) throw new TenantAccessError("VALIDATION_FAILED", 400);
    const { actor } = await this.tenantService.authorize(session, tenantId, requestId);
    const [record] = await withTenantContext(this.database, tenantId, (tx) =>
      new FileRepository(tx, tenantId).getById(fileId));
    if (!record || record.status !== "available") throw new TenantAccessError("FILE_NOT_FOUND", 404);
    assertVisible(actor, record);
    await withTenantContext(this.database, tenantId, (tx) =>
      new FileRepository(tx, tenantId).markDeleted(fileId));
    // 元数据先隐藏文件，再删除对象；对象删除失败只留下可清理的孤儿对象。
    await this.storage.delete(record.objectKey);
  }
}

function validateUpload(input: FileUploadInput): void {
  if (!input || typeof input !== "object" || !(input.body instanceof Uint8Array) ||
      input.body.byteLength === 0) {
    throw new TenantAccessError("VALIDATION_FAILED", 400);
  }
  if (input.body.byteLength > MAX_FILE_BYTES) {
    throw new TenantAccessError("FILE_TOO_LARGE", 413);
  }
  const filename = typeof input.filename === "string" ? input.filename.trim() : "";
  if (!filename || filename.length > 512 || /[/\\\0]/.test(filename)) {
    throw new TenantAccessError("VALIDATION_FAILED", 400);
  }
  if (typeof input.contentType !== "string" || input.contentType.length > 160 ||
      !SAFE_CONTENT_TYPE.test(input.contentType)) {
    throw new TenantAccessError("VALIDATION_FAILED", 400);
  }
}

function assertVisible(
  actor: { userId: string; role: "owner" | "admin" | "member" },
  record: { ownerUserId: string }
): void {
  if (actor.role !== "owner" && actor.role !== "admin" && record.ownerUserId !== actor.userId) {
    throw new TenantAccessError("FILE_NOT_FOUND", 404);
  }
}

function bucketOf(storage: ObjectStorage): string {
  // ObjectStorage Port 不暴露 bucket；从 Adapter 的只读属性读取，缺省为 provider 名。
  const candidate = storage as ObjectStorage & { bucket?: unknown };
  return typeof candidate.bucket === "string" && candidate.bucket ? candidate.bucket : storage.provider;
}

interface PublicFile {
  readonly id: string;
  readonly storageProvider: string;
  readonly bucket: string;
  readonly objectKey: string;
  readonly originalFilename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksumSha256: string;
  readonly status: string;
  readonly createdAt: Date;
}

function publicFile(record: Record<string, unknown>): PublicFile {
  return {
    id: record.id, storageProvider: record.storageProvider, bucket: record.bucket,
    objectKey: record.objectKey, originalFilename: record.originalFilename,
    contentType: record.contentType, sizeBytes: record.sizeBytes,
    checksumSha256: record.checksumSha256, status: record.status,
    createdAt: record.createdAt
  } as PublicFile;
}