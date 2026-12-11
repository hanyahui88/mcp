import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const CREDENTIAL_ALGORITHM_VERSION = "A256GCM+ENVELOPE:v1";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface CredentialKeyContext {
  tenantId: string;
  connectionId: string;
  credentialId: string;
  credentialScope: "personal" | "tenant_shared";
  ownerUserId: string | null;
}

export interface WrappedDataKey {
  encryptedDek: Buffer;
  kmsKeyId: string;
  keyVersion: string;
}

/** KMS Port：生产实现应映射到云 KMS/Secret Manager 的 Encrypt/Decrypt API。 */
export interface KeyEncryptionPort {
  wrapKey(dek: Buffer, context: CredentialKeyContext): Promise<WrappedDataKey>;
  unwrapKey(wrapped: WrappedDataKey, context: CredentialKeyContext): Promise<Buffer>;
  /** Optional provider-side rewrap; implementations must not return plaintext key material. */
  rewrapKey?(wrapped: WrappedDataKey, context: CredentialKeyContext): Promise<WrappedDataKey>;
}

export interface EncryptedCredential {
  secretCiphertext: Buffer;
  secretNonce: Buffer;
  secretTag: Buffer;
  encryptedDek: Buffer;
  kmsKeyId: string;
  keyVersion: string;
  algorithmVersion: string;
}

export class CredentialEncryptionError extends Error {
  constructor(readonly code: "KEY_UNAVAILABLE" | "DECRYPTION_FAILED" | "INVALID_CIPHERTEXT") {
    super(code);
    this.name = "CredentialEncryptionError";
  }
}

function aad(context: CredentialKeyContext): Buffer {
  return Buffer.from([
    context.tenantId, context.connectionId, context.credentialId,
    context.credentialScope, context.ownerUserId ?? "tenant-shared",
    CREDENTIAL_ALGORITHM_VERSION
  ].join("|"), "utf8");
}

function assertKey(key: Buffer): void {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new CredentialEncryptionError("INVALID_CIPHERTEXT");
  }
}

/** 每条凭证生成独立 DEK；AES-256-GCM 的 AAD 将密文绑定到租户/连接/凭证所有者。 */
export async function encryptCredential(
  plaintext: Buffer,
  context: CredentialKeyContext,
  keyEncryption: KeyEncryptionPort
): Promise<EncryptedCredential> {
  const dek = randomBytes(KEY_BYTES);
  const nonce = randomBytes(NONCE_BYTES);
  try {
    const cipher = createCipheriv("aes-256-gcm", dek, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(aad(context));
    const secretCiphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const secretTag = cipher.getAuthTag();
    const wrapped = await keyEncryption.wrapKey(dek, context);
    if (!wrapped.encryptedDek.length || !wrapped.kmsKeyId || !wrapped.keyVersion) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    return {
      secretCiphertext, secretNonce: nonce, secretTag,
      encryptedDek: wrapped.encryptedDek, kmsKeyId: wrapped.kmsKeyId,
      keyVersion: wrapped.keyVersion, algorithmVersion: CREDENTIAL_ALGORITHM_VERSION
    };
  } catch (error) {
    if (error instanceof CredentialEncryptionError) throw error;
    throw new CredentialEncryptionError("KEY_UNAVAILABLE");
  } finally {
    dek.fill(0);
  }
}

/** 只有可信服务端凭证解析器可以调用；AAD 不匹配或密文被篡改时一律失败。 */
export async function decryptCredential(
  encrypted: EncryptedCredential,
  context: CredentialKeyContext,
  keyEncryption: KeyEncryptionPort
): Promise<Buffer> {
  if (encrypted.algorithmVersion !== CREDENTIAL_ALGORITHM_VERSION ||
      encrypted.secretNonce.length !== NONCE_BYTES || encrypted.secretTag.length !== TAG_BYTES) {
    throw new CredentialEncryptionError("INVALID_CIPHERTEXT");
  }
  let dek: Buffer;
  try {
    dek = await keyEncryption.unwrapKey({
      encryptedDek: encrypted.encryptedDek,
      kmsKeyId: encrypted.kmsKeyId,
      keyVersion: encrypted.keyVersion
    }, context);
  } catch {
    throw new CredentialEncryptionError("KEY_UNAVAILABLE");
  }
  try {
    assertKey(dek);
    const decipher = createDecipheriv("aes-256-gcm", dek, encrypted.secretNonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad(context));
    decipher.setAuthTag(encrypted.secretTag);
    return Buffer.concat([decipher.update(encrypted.secretCiphertext), decipher.final()]);
  } catch {
    throw new CredentialEncryptionError("DECRYPTION_FAILED");
  } finally {
    dek.fill(0);
  }
}

/**
 * 仅供 NODE_ENV=development/test 的本地适配器。
 * 生产环境必须注入真实 KMS Port；禁止从环境变量回退到本地密钥。
 */
export class LocalDevelopmentKeyEncryption implements KeyEncryptionPort {
  private readonly masterKey: Buffer;

  constructor(masterKey: Buffer, private readonly keyId = "local-development-only", environment = process.env.NODE_ENV) {
    if (environment === "production") throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    assertKey(masterKey);
    this.masterKey = Buffer.from(masterKey);
  }

  async wrapKey(dek: Buffer, context: CredentialKeyContext): Promise<WrappedDataKey> {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.masterKey, nonce);
    cipher.setAAD(aad(context));
    const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
    return {
      encryptedDek: Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]),
      kmsKeyId: this.keyId,
      keyVersion: "local-v1"
    };
  }

  async unwrapKey(wrapped: WrappedDataKey, context: CredentialKeyContext): Promise<Buffer> {
    if (wrapped.kmsKeyId !== this.keyId || wrapped.keyVersion !== "local-v1" ||
        wrapped.encryptedDek.length !== NONCE_BYTES + TAG_BYTES + KEY_BYTES) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    try {
      const nonce = wrapped.encryptedDek.subarray(0, NONCE_BYTES);
      const tag = wrapped.encryptedDek.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
      const ciphertext = wrapped.encryptedDek.subarray(NONCE_BYTES + TAG_BYTES);
      const decipher = createDecipheriv("aes-256-gcm", this.masterKey, nonce);
      decipher.setAAD(aad(context));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new CredentialEncryptionError("DECRYPTION_FAILED");
    }
  }
}

/** 仅重新包装 DEK，不解密业务凭证正文；用于 KMS 主密钥轮换。 */
export async function rewrapCredentialDataKey(
  encryptedDek: Buffer,
  kmsKeyId: string,
  keyVersion: string,
  context: CredentialKeyContext,
  currentKeyEncryption: KeyEncryptionPort,
  nextKeyEncryption: KeyEncryptionPort
): Promise<WrappedDataKey> {
  const currentWrapped = { encryptedDek, kmsKeyId, keyVersion };
  if (currentKeyEncryption === nextKeyEncryption && currentKeyEncryption.rewrapKey) {
    try {
      const wrapped = await currentKeyEncryption.rewrapKey(currentWrapped, context);
      if (!wrapped.encryptedDek.length || !wrapped.kmsKeyId || !wrapped.keyVersion) {
        throw new CredentialEncryptionError("KEY_UNAVAILABLE");
      }
      return wrapped;
    } catch (error) {
      if (error instanceof CredentialEncryptionError) throw error;
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
  }
  let dek: Buffer;
  try {
    dek = await currentKeyEncryption.unwrapKey(currentWrapped, context);
  } catch {
    throw new CredentialEncryptionError("KEY_UNAVAILABLE");
  }
  try {
    assertKey(dek);
    const wrapped = await nextKeyEncryption.wrapKey(dek, context);
    if (!wrapped.encryptedDek.length || !wrapped.kmsKeyId || !wrapped.keyVersion) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    return wrapped;
  } catch (error) {
    if (error instanceof CredentialEncryptionError) throw error;
    throw new CredentialEncryptionError("KEY_UNAVAILABLE");
  } finally {
    dek.fill(0);
  }
}
