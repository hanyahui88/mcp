import path from "node:path";

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Environment variable " + name + " must be a positive integer.");
  }
  return value;
}

function nonEmpty(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value || fallback;
}

const host = nonEmpty("HOST", "127.0.0.1");

export const config = {
  host,
  port: positiveInteger("PORT", 8081),
  allowedHosts: (process.env.ALLOWED_HOSTS ?? "").split(",").map((item) => item.trim()).filter(Boolean),
  warehouse: {
    baseUrl: nonEmpty("WAREHOUSE_API_BASE_URL", "http://127.0.0.1:30600"),
    batchImportPath: nonEmpty("WAREHOUSE_API_BATCH_IMPORT_PATH", "/warehouse/warehouse/batchImport"),
    fileField: nonEmpty("WAREHOUSE_IMPORT_FILE_FIELD", "file"),
    typeField: process.env.WAREHOUSE_IMPORT_TYPE_FIELD ?? "type",
    timeoutMs: positiveInteger("WAREHOUSE_API_TIMEOUT_MS", 600_000),
    // 后端 batchImportCheck 强制要求的导入身份，缺失会返回 A0004 而不是解析文件。
    // userId 为 SwAesUtils 加密后的密文；userPhone 属敏感信息，仅存于本机 .env。
    identity: {
      userId: (process.env.WAREHOUSE_IMPORT_USER_ID ?? "").trim(),
      agencyId: (process.env.WAREHOUSE_IMPORT_AGENCY_ID ?? "").trim(),
      agencyName: (process.env.WAREHOUSE_IMPORT_AGENCY_NAME ?? "").trim()
    }
  },
  auth: {
    // Token 文件仅存放在服务端本机数据目录，不通过环境变量配置。
    credentialsDirectory: path.resolve("./data/credentials")
  },
  upload: {
    storageDirectory: path.resolve(process.env.UPLOAD_STORAGE_DIRECTORY ?? "./data/uploads"),
    maxFileSizeBytes: positiveInteger("UPLOAD_MAX_FILE_SIZE_BYTES", 20 * 1024 * 1024),
    fileTtlMs: positiveInteger("UPLOAD_FILE_TTL_MS", 2 * 60 * 60 * 1000),
    cleanupIntervalMs: positiveInteger("UPLOAD_CLEANUP_INTERVAL_MS", 10 * 60 * 1000)
  }
} as const;
