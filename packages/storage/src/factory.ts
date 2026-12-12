import { S3Client } from "@aws-sdk/client-s3";
import type { ObjectStorage } from "@mcp/core";
import { LocalObjectStorage } from "./local-object-storage.js";
import { OssObjectStorage, createOssClient } from "./oss-object-storage.js";
import { S3ObjectStorage } from "./s3-object-storage.js";

export type StorageConfig =
  | { readonly provider: "local"; readonly directory: string }
  | {
    readonly provider: "s3" | "r2";
    readonly bucket: string;
    readonly region: string;
    readonly accessKeyId: string;
    readonly accessKeySecret: string;
    readonly endpoint?: string;
    readonly forcePathStyle?: boolean;
  }
  | {
    readonly provider: "oss";
    readonly bucket: string;
    readonly region: string;
    readonly accessKeyId: string;
    readonly accessKeySecret: string;
    readonly endpoint?: string;
  };

/**
 * 按配置创建 ObjectStorage 实现。
 *
 * 业务代码只依赖 ObjectStorage Port；切换 Provider 不改变调用方。
 * 凭证必须由 Secret Manager/KMS 解析后通过配置注入，禁止写入源码或日志。
 */
export function createObjectStorage(config: StorageConfig): ObjectStorage {
  if (config.provider === "local") return new LocalObjectStorage(config.directory);
  requireCredentials(config.accessKeyId, config.accessKeySecret);
  if (config.provider === "oss") {
    return new OssObjectStorage({
      bucket: config.bucket,
      client: createOssClient({
        region: config.region, bucket: config.bucket,
        accessKeyId: config.accessKeyId, accessKeySecret: config.accessKeySecret,
        ...(config.endpoint ? { endpoint: config.endpoint } : {})
      })
    });
  }
  if (config.provider === "r2" && !config.endpoint) {
    throw new Error("R2 requires STORAGE_ENDPOINT");
  }
  const client = new S3Client({
    region: config.region,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.accessKeySecret },
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    forcePathStyle: config.forcePathStyle ?? Boolean(config.endpoint)
  });
  return new S3ObjectStorage({ client, bucket: config.bucket, provider: config.provider });
}

/** 从部署环境解析存储配置；空值或未知 Provider 明确失败。 */
export function parseStorageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const provider = env.STORAGE_PROVIDER?.trim();
  if (provider === "local") {
    return { provider, directory: env.STORAGE_LOCAL_DIRECTORY?.trim() || "./data/objects" };
  }
  if (provider !== "oss" && provider !== "s3" && provider !== "r2") {
    throw new Error("STORAGE_PROVIDER 必须是 local、oss、s3 或 r2");
  }
  const required = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`缺少 ${name}`);
    return value;
  };
  const config = {
    provider,
    bucket: required("STORAGE_BUCKET"),
    region: required("STORAGE_REGION"),
    accessKeyId: required("STORAGE_ACCESS_KEY_ID"),
    accessKeySecret: required("STORAGE_ACCESS_KEY_SECRET"),
    ...(env.STORAGE_ENDPOINT?.trim() ? { endpoint: env.STORAGE_ENDPOINT.trim() } : {})
  };
  if (provider === "r2" && !("endpoint" in config)) throw new Error("R2 requires STORAGE_ENDPOINT");
  return config as StorageConfig;
}

function requireCredentials(accessKeyId: string, accessKeySecret: string): void {
  if (!accessKeyId || !accessKeySecret) throw new Error("Storage credentials are required");
}