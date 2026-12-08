import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

export interface UploadedFile {
  fileId: string;
  originalName: string;
  path: string;
  sizeBytes: number;
  expiresAt: Date;
}

export interface UploadResult {
  fileId: string;
  fileName: string;
  sizeBytes: number;
  expiresAt: string;
}

export class FileStorage {
  private readonly files = new Map<string, UploadedFile>();

  async initialize(): Promise<void> {
    await mkdir(config.upload.storageDirectory, { recursive: true });
    // Metadata is in-memory in this migration. Files from a previous process
    // cannot be referenced safely, so remove these orphaned files at startup.
    const entries = await readdir(config.upload.storageDirectory, { withFileTypes: true });
    await Promise.all(entries.filter((entry) => entry.isFile()).map((entry) =>
      rm(path.join(config.upload.storageDirectory, entry.name), { force: true })
    ));
  }

  async store(originalName: string | undefined, bytes: Buffer): Promise<UploadResult> {
    await this.cleanupExpired();
    if (bytes.length === 0) throw new Error("上传文件不能为空。");
    if (!originalName?.trim()) throw new Error("缺少文件名。");
    if (bytes.length > config.upload.maxFileSizeBytes) throw new Error("文件大小超过限制。");

    const safeName = path.posix.basename(originalName.replaceAll("\\\\", "/")).replace(/[\r\n\0]/g, "");
    const lowerName = safeName.toLowerCase();
    const extension = path.extname(lowerName);
    if (extension !== ".xlsx" && extension !== ".xls") {
      throw new Error("仅支持 .xlsx 和 .xls 格式。");
    }
    if (!this.hasExcelSignature(bytes, extension)) {
      throw new Error("文件内容与 Excel 格式不匹配，文件可能已损坏。");
    }

    const fileId = randomUUID();
    const filePath = path.join(config.upload.storageDirectory, fileId + extension);
    const expiresAt = new Date(Date.now() + config.upload.fileTtlMs);
    await writeFile(filePath, bytes, { flag: "wx", mode: 0o600 });
    this.files.set(fileId, { fileId, originalName: safeName, path: filePath, sizeBytes: bytes.length, expiresAt });

    return { fileId, fileName: safeName, sizeBytes: bytes.length, expiresAt: expiresAt.toISOString() };
  }

  async get(fileId: string): Promise<{ file: UploadedFile; bytes: Buffer }> {
    await this.cleanupExpired();
    const file = this.files.get(fileId);
    if (!file) throw new Error("文件不存在或已过期，请重新上传。");
    const fileStat = await stat(file.path).catch(() => null);
    if (!fileStat?.isFile()) {
      this.files.delete(fileId);
      throw new Error("服务端临时文件不存在，请重新上传。");
    }
    return { file, bytes: await readFile(file.path) };
  }

  async cleanupExpired(): Promise<void> {
    const now = Date.now();
    const expired = [...this.files.values()].filter((file) => file.expiresAt.getTime() <= now);
    await Promise.all(expired.map(async (file) => {
      this.files.delete(file.fileId);
      await rm(file.path, { force: true }).catch(() => undefined);
    }));
  }

  startCleanup(): NodeJS.Timeout {
    const timer = setInterval(() => { void this.cleanupExpired(); }, config.upload.cleanupIntervalMs);
    timer.unref();
    return timer;
  }

  private hasExcelSignature(bytes: Buffer, extension: string): boolean {
    if (extension === ".xlsx") {
      return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
        && bytes[2] === 0x03 && bytes[3] === 0x04;
    }
    return bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf
      && bytes[2] === 0x11 && bytes[3] === 0xe0 && bytes[4] === 0xa1
      && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1;
  }
}

export const fileStorage = new FileStorage();
