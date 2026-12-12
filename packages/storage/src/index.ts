/**
 * 对象存储适配器包。
 *
 * 业务层只依赖 @mcp/core 的 ObjectStorage Port；本包提供 OSS、S3、R2 和
 * Local Test 实现。Provider 切换不会自动迁移历史对象，迁移必须走独立流程。
 */
export { LocalObjectStorage, assertObjectKey } from "./local-object-storage.js";
export { S3ObjectStorage } from "./s3-object-storage.js";
export type { S3ObjectStorageConfig } from "./s3-object-storage.js";
export { OssObjectStorage, createOssClient } from "./oss-object-storage.js";
export type { OssClientConfig, OssClientLike, OssObjectStorageConfig } from "./oss-object-storage.js";
export { createObjectStorage, parseStorageConfig } from "./factory.js";
export type { StorageConfig } from "./factory.js";
export { ObjectMigrationService } from "./migration.js";
export type { MigrationInput, MigrationObject, MigrationOutcome, MigrationResult } from "./migration.js";