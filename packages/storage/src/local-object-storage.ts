import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import type {
  MultipartPart,
  MultipartUploadHandle,
  ObjectStorage,
  ObjectStorageMultipart,
  PutObjectInput,
  StoredObject
} from "@mcp/core";

/** 拒绝对象键中的控制字符，避免路径/日志注入。 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 对象键必须是不逃逸根目录的相对路径；所有 Provider 共用同一规则。 */
export function assertObjectKey(key: string): string {
  if (typeof key !== "string" || key.length === 0 || key.length > 1024 ||
      key.startsWith("/") || key.includes("\\") || key.includes("//") || hasControlCharacter(key)) {
    throw new Error("Invalid object key");
  }
  if (key.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error("Invalid object key");
  }
  return key;
}

interface LocalMetadata {
  contentType: string;
  checksumSha256: string;
  metadata: Record<string, string>;
  lastModified: string;
}

/** 本地文件系统适配器；仅开发/测试使用，不用于生产对象存储。 */
export class LocalObjectStorage implements ObjectStorage {
  readonly provider = "local" as const;
  readonly multipart: ObjectStorageMultipart;
  private readonly uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>();
  private readonly root: string;

  constructor(directory: string) {
    this.root = resolve(directory);
    this.multipart = {
      create: async (key, _contentType) => {
        assertObjectKey(key);
        const uploadId = randomUUID();
        this.uploads.set(uploadId, { key, parts: new Map() });
        return { key, uploadId };
      },
      uploadPart: async (handle, partNumber, body) => {
        validatePart(this.uploads.get(handle.uploadId), handle.uploadId, partNumber);
        this.uploads.get(handle.uploadId)?.parts.set(partNumber, Buffer.from(body));
        return { partNumber, etag: digest(body) };
      },
      complete: async (handle, parts) => {
        const upload = this.uploads.get(handle.uploadId);
        if (!upload) throw new Error("Multipart upload not found");
        const ordered = validateParts(parts);
        const body = Buffer.concat(ordered.map((part) => {
          const buffer = upload.parts.get(part.partNumber);
          if (!buffer) throw new Error("Multipart part missing");
          return buffer;
        }));
        this.uploads.delete(handle.uploadId);
        return this.put({ key: upload.key, body, contentType: "application/octet-stream" });
      },
      abort: async (handle) => { this.uploads.delete(handle.uploadId); }
    };
  }

  async put(input: PutObjectInput): Promise<StoredObject> {
    const path = this.pathFor(assertObjectKey(input.key));
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.tmp-${randomUUID()}`;
    const checksumSha256 = digest(input.body);
    const metadata: LocalMetadata = {
      contentType: input.contentType,
      checksumSha256,
      metadata: { ...(input.metadata ?? {}) },
      lastModified: new Date().toISOString()
    };
    await writeFile(temporary, input.body);
    await rename(temporary, path);
    await writeFile(`${path}.meta.json`, JSON.stringify(metadata));
    return toStoredObject(input.key, input.body.byteLength, metadata, checksumSha256);
  }

  async get(key: string): Promise<{ body: Uint8Array; object: StoredObject }> {
    const object = await this.head(key);
    if (!object) throw new Error("Object not found");
    await assertObjectKey(key);
    const body = await readFile(this.pathFor(key));
    return { body, object };
  }

  async delete(key: string): Promise<void> {
    await assertObjectKey(key);
    const path = this.pathFor(key);
    await rm(path, { force: true });
    await rm(`${path}.meta.json`, { force: true });
  }

  async head(key: string): Promise<StoredObject | null> {
    await assertObjectKey(key);
    const path = this.pathFor(key);
    let fileStat: Awaited<ReturnType<typeof stat>>;
    try { fileStat = await stat(path); } catch { return null; }
    if (!fileStat.isFile()) return null;
    let metadata: LocalMetadata;
    try {
      metadata = JSON.parse(await readFile(`${path}.meta.json`, "utf8")) as LocalMetadata;
    } catch {
      return null;
    }
    return toStoredObject(key, fileStat.size, metadata, metadata.checksumSha256);
  }

  async signedDownloadUrl(key: string, expiresInSeconds: number): Promise<string> {
    await assertObjectKey(key);
    if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 86_400) {
      throw new Error("Invalid signed URL expiry");
    }
    return `local://${encodeURIComponent(key)}?expires=${Date.now() + expiresInSeconds * 1000}`;
  }

  private pathFor(key: string): string {
    const target = resolve(this.root, key);
    if (target !== this.root && !target.startsWith(`${this.root}${sep}`)) {
      throw new Error("Invalid object key");
    }
    return target;
  }
}

function digest(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

function toStoredObject(key: string, sizeBytes: number, metadata: LocalMetadata, checksum: string): StoredObject {
  return {
    key,
    sizeBytes,
    contentType: metadata.contentType,
    checksumSha256: checksum,
    etag: checksum,
    lastModified: new Date(metadata.lastModified),
    metadata: metadata.metadata
  };
}

function validatePart(upload: { key: string; parts: Map<number, Uint8Array> } | undefined,
  uploadId: string, partNumber: number): void {
  if (!upload) throw new Error(`Multipart upload not found: ${uploadId}`);
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
    throw new Error("Invalid multipart part number");
  }
}

function validateParts(parts: readonly MultipartPart[]): MultipartPart[] {
  if (!parts.length) throw new Error("Multipart upload requires parts");
  const numbers = new Set<number>();
  for (const part of parts) {
    if (!Number.isInteger(part.partNumber) || part.partNumber < 1 || numbers.has(part.partNumber)) {
      throw new Error("Invalid multipart part list");
    }
    numbers.add(part.partNumber);
  }
  return [...parts].sort((a, b) => a.partNumber - b.partNumber);
}