import { createHash } from "node:crypto";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type {
  MultipartPart,
  MultipartUploadHandle,
  ObjectStorage,
  ObjectStorageMultipart,
  PutObjectInput,
  StoredObject
} from "@mcp/core";
import { assertObjectKey } from "./local-object-storage.js";

export interface S3ObjectStorageConfig {
  readonly client: S3Client;
  readonly bucket: string;
  readonly provider: "s3" | "r2";
}

/** AWS S3 与 Cloudflare R2（S3 兼容）共用的适配器；SDK 只在本文件内出现。 */
export class S3ObjectStorage implements ObjectStorage {
  readonly provider: "s3" | "r2";
  readonly multipart: ObjectStorageMultipart;
  private readonly bucket: string;
  private readonly client: S3Client;

  constructor(config: S3ObjectStorageConfig) {
    if (!config.bucket.trim()) throw new Error("S3 bucket is required");
    this.client = config.client;
    this.bucket = config.bucket;
    this.provider = config.provider;
    this.multipart = {
      create: async (key, contentType) => {
        assertObjectKey(key);
        const response = await this.client.send(new CreateMultipartUploadCommand({
          Bucket: this.bucket, Key: key, ContentType: contentType
        }));
        if (!response.UploadId) throw new Error("S3 did not return an upload id");
        return { key, uploadId: response.UploadId };
      },
      uploadPart: async (handle, partNumber, body) => {
        const response = await this.client.send(new UploadPartCommand({
          Bucket: this.bucket, Key: handle.key, UploadId: handle.uploadId,
          PartNumber: partNumber, Body: body
        }));
        if (!response.ETag) throw new Error("S3 did not return a part ETag");
        return { partNumber, etag: response.ETag };
      },
      complete: async (handle, parts) => {
        await this.client.send(new CompleteMultipartUploadCommand({
          Bucket: this.bucket, Key: handle.key, UploadId: handle.uploadId,
          MultipartUpload: { Parts: parts.map((part) => ({
            PartNumber: part.partNumber, ETag: part.etag
          })) }
        }));
        const object = await this.head(handle.key);
        if (!object) throw new Error("S3 object missing after multipart completion");
        return object;
      },
      abort: async (handle) => {
        await this.client.send(new AbortMultipartUploadCommand({
          Bucket: this.bucket, Key: handle.key, UploadId: handle.uploadId
        }));
      }
    };
  }

  async put(input: PutObjectInput): Promise<StoredObject> {
    assertObjectKey(input.key);
    const checksumSha256 = sha256(input.body);
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket, Key: input.key, Body: input.body,
      ContentType: input.contentType,
      Metadata: { ...(input.metadata ?? {}), sha256: checksumSha256 }
    }));
    const object = await this.head(input.key);
    if (!object) throw new Error("S3 object missing after upload");
    return object;
  }

  async get(key: string): Promise<{ body: Uint8Array; object: StoredObject }> {
    assertObjectKey(key);
    const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!response.Body) throw new Error("S3 object body is missing");
    const bytes = await response.Body.transformToByteArray();
    const object = await this.head(key);
    if (!object) throw new Error("S3 object missing after download");
    return { body: bytes, object };
  }

  async delete(key: string): Promise<void> {
    assertObjectKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async head(key: string): Promise<StoredObject | null> {
    assertObjectKey(key);
    try {
      const response = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      const metadata = { ...(response.Metadata ?? {}) };
      const checksum = /^[0-9a-f]{64}$/.test(metadata.sha256 ?? "") ? metadata.sha256
        : response.ChecksumSHA256 ? base64ToHex(response.ChecksumSHA256) : undefined;
      return {
        key,
        sizeBytes: response.ContentLength ?? 0,
        contentType: response.ContentType ?? "application/octet-stream",
        ...(response.ETag ? { etag: response.ETag.replace(/^"|"$/g, "") } : {}),
        ...(checksum ? { checksumSha256: checksum } : {}),
        ...(response.LastModified ? { lastModified: response.LastModified } : {}),
        metadata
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
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: expiresInSeconds
    });
  }
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return value.name === "NotFound" || value.name === "NoSuchKey" || value.$metadata?.httpStatusCode === 404;
}

function base64ToHex(value: string): string {
  return Buffer.from(value, "base64").toString("hex");
}

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}