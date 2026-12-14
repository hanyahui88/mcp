import { createHash } from "node:crypto";
import OSS from "ali-oss";
import type {
  ObjectStorage,
  ObjectStorageMultipart,
  PutObjectInput,
  StoredObject
} from "@mcp/core";
import { assertObjectKey } from "./local-object-storage.js";

/** ali-oss 客户端的最小结构接口；生产由 createOssClient 构造，测试可注入 Mock。 */
export interface OssClientLike {
  put(key: string, body: Uint8Array, options: { mime: string; meta?: Record<string, string> }): Promise<{ etag?: string }>;
  get(key: string): Promise<{ content: Uint8Array; res?: { headers?: Record<string, string> } }>;
  delete(key: string): Promise<unknown>;
  head(key: string): Promise<{
    etag?: string;
    lastModified?: string;
    res?: { headers?: Record<string, string> };
    meta?: Record<string, string>;
  }>;
  signatureUrlV4(method: "GET", expires: number, request: undefined, key: string): Promise<string>;
  initMultipartUpload(key: string, options: { mime: string }): Promise<{ uploadId: string }>;
  uploadPart(key: string, uploadId: string, partNo: number, body: Uint8Array): Promise<{ etag: string }>;
  completeMultipartUpload(
    key: string, uploadId: string, parts: Array<{ number: number; etag: string }>
  ): Promise<unknown>;
  abortMultipartUpload(key: string, uploadId: string): Promise<unknown>;
}

export interface OssObjectStorageConfig {
  readonly client: OssClientLike;
  readonly bucket: string;
}

/** 阿里云 OSS 适配器；OSS 与 S3 的分页/签名差异封装在本文件。 */
export class OssObjectStorage implements ObjectStorage {
  readonly provider = "oss" as const;
  readonly multipart: ObjectStorageMultipart;
  private readonly client: OssClientLike;
  private readonly bucket: string;

  constructor(config: OssObjectStorageConfig) {
    if (!config.bucket.trim()) throw new Error("OSS bucket is required");
    this.client = config.client;
    this.bucket = config.bucket;
    this.multipart = {
      create: async (key, contentType) => {
        assertObjectKey(key);
        const response = await this.client.initMultipartUpload(key, { mime: contentType });
        if (!response.uploadId) throw new Error("OSS did not return an upload id");
        return { key, uploadId: response.uploadId };
      },
      uploadPart: async (handle, partNumber, body) => {
        const response = await this.client.uploadPart(handle.key, handle.uploadId, partNumber, body);
        return { partNumber, etag: response.etag };
      },
      complete: async (handle, parts) => {
        await this.client.completeMultipartUpload(handle.key, handle.uploadId,
          parts.map((part) => ({ number: part.partNumber, etag: part.etag })));
        const object = await this.head(handle.key);
        if (!object) throw new Error("OSS object missing after multipart completion");
        return object;
      },
      abort: async (handle) => {
        await this.client.abortMultipartUpload(handle.key, handle.uploadId);
      }
    };
  }

  async put(input: PutObjectInput): Promise<StoredObject> {
    assertObjectKey(input.key);
    await this.client.put(input.key, input.body, {
      mime: input.contentType,
      meta: { ...(input.metadata ?? {}), sha256: sha256(input.body) }
    });
    const object = await this.head(input.key);
    if (!object) throw new Error("OSS object missing after upload");
    return object;
  }

  async get(key: string): Promise<{ body: Uint8Array; object: StoredObject }> {
    assertObjectKey(key);
    const response = await this.client.get(key);
    const object = await this.head(key);
    if (!object) throw new Error("OSS object missing after download");
    return { body: response.content, object };
  }

  async delete(key: string): Promise<void> {
    assertObjectKey(key);
    await this.client.delete(key);
  }

  async head(key: string): Promise<StoredObject | null> {
    assertObjectKey(key);
    try {
      const response = await this.client.head(key);
      const headers = response.res?.headers ?? {};
      const meta = response.meta ?? {};
      const size = Number(headers["content-length"] ?? meta.size ?? 0);
      return {
        key,
        sizeBytes: Number.isFinite(size) ? size : 0,
        contentType: headers["content-type"] ?? "application/octet-stream",
        ...(response.etag ? { etag: response.etag.replace(/^"|"$/g, "") } : {}),
        ...(/^[0-9a-f]{64}$/.test(meta.sha256 ?? "") ? { checksumSha256: meta.sha256 } : {}),
        ...(response.lastModified ? { lastModified: new Date(response.lastModified) } : {}),
        metadata: meta
      };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async signedDownloadUrl(key: string, expiresInSeconds: number): Promise<string> {
    assertObjectKey(key);
    if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 86_400) {
      throw new Error("Invalid signed URL expiry");
    }
    return this.client.signatureUrlV4("GET", expiresInSeconds, undefined, key);
  }
}

export interface OssClientConfig {
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
  readonly endpoint?: string;
  readonly secure?: boolean;
}

/** 生产 OSS 客户端；凭证由 Secret Manager/KMS 解析后注入。 */
export function createOssClient(config: OssClientConfig): OssClientLike {
  // V4 签名要求使用 OSS 专用 Region ID；兼容历史 STORAGE_REGION（如 cn-guangzhou）。
  const region = config.region.startsWith("oss-") ? config.region : `oss-${config.region}`;
  return new OSS({
    region,
    authorizationV4: true,
    bucket: config.bucket,
    accessKeyId: config.accessKeyId,
    accessKeySecret: config.accessKeySecret,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    secure: config.secure ?? true
  }) as unknown as OssClientLike;
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { status?: unknown; code?: unknown };
  return value.status === 404 || value.code === "NoSuchKey" || value.code === "NotFound";
}

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}