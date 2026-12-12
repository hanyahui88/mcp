/** ObjectStorage Port；业务层只依赖该接口，不直接导入厂商 SDK。 */
export type ObjectStorageProvider = "oss" | "s3" | "r2" | "local";

export interface StoredObject {
  readonly key: string;
  readonly sizeBytes: number;
  readonly contentType: string;
  readonly etag?: string;
  readonly checksumSha256?: string;
  readonly lastModified?: Date;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface PutObjectInput {
  readonly key: string;
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface ObjectStorage {
  readonly provider: ObjectStorageProvider;
  put(input: PutObjectInput): Promise<StoredObject>;
  get(key: string): Promise<{ body: Uint8Array; object: StoredObject }>;
  delete(key: string): Promise<void>;
  head(key: string): Promise<StoredObject | null>;
  /** 短期签名 URL；调用方必须校验 tenant/file 授权后再生成。 */
  signedDownloadUrl(key: string, expiresInSeconds: number): Promise<string>;
  /** 大文件分段上传能力；不支持时为空。 */
  readonly multipart?: ObjectStorageMultipart;
}

export interface MultipartUploadHandle {
  readonly key: string;
  readonly uploadId: string;
}

export interface MultipartPart {
  readonly partNumber: number;
  readonly etag: string;
}

export interface ObjectStorageMultipart {
  create(key: string, contentType: string): Promise<MultipartUploadHandle>;
  uploadPart(handle: MultipartUploadHandle, partNumber: number, body: Uint8Array): Promise<MultipartPart>;
  complete(handle: MultipartUploadHandle, parts: readonly MultipartPart[]): Promise<StoredObject>;
  abort(handle: MultipartUploadHandle): Promise<void>;
}