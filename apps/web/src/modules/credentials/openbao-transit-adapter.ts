import type { CredentialKeyContext, KeyEncryptionPort, WrappedDataKey } from "./credential-crypto.js";
import { CredentialEncryptionError, LocalDevelopmentKeyEncryption } from "./credential-crypto.js";

const DEK_BYTES = 32;
const KEY_ID_PREFIX = "openbao-transit:";

export interface OpenBaoTransitConfig {
  address: string;
  token: string;
  mountPath: string;
  keyName: string;
  namespace?: string;
  timeoutMs: number;
}

export interface OpenBaoTransitKeyInfo {
  keyId: string;
  latestVersion: number;
  minDecryptionVersion: number;
  keyVersions: number[];
}

interface OpenBaoResponse<T> {
  data?: T;
  errors?: string[];
}

interface TransitKeyData {
  type?: string;
  derived?: boolean;
  deletion_allowed?: boolean;
  exportable?: boolean;
  allow_plaintext_backup?: boolean;
  supports_encryption?: boolean;
  supports_decryption?: boolean;
  latest_version?: number;
  min_decryption_version?: number;
  keys?: Record<string, number>;
}

export class OpenBaoConfigurationError extends Error {
  constructor() {
    super("OPENBAO_CONFIGURATION_INVALID");
    this.name = "OpenBaoConfigurationError";
  }
}

export function parseOpenBaoTransitConfig(
  env: Record<string, string | undefined>,
  nodeEnv = env.NODE_ENV ?? "development"
): OpenBaoTransitConfig {
  const rawAddress = env.OPENBAO_ADDR?.trim();
  const token = env.OPENBAO_TOKEN?.trim();
  const mountPath = (env.OPENBAO_TRANSIT_MOUNT?.trim() || "transit").replace(/^\/+|\/+$/g, "");
  const keyName = env.OPENBAO_TRANSIT_KEY?.trim();
  const namespace = env.OPENBAO_NAMESPACE?.trim() || undefined;
  const timeoutMs = env.OPENBAO_TIMEOUT_MS === undefined ? 5000 : Number(env.OPENBAO_TIMEOUT_MS);

  if (!rawAddress || !token || !keyName || /\s/.test(token) ||
      !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(mountPath) ||
      !/^[A-Za-z0-9_-]+$/.test(keyName) ||
      (namespace !== undefined && /[\r\n]/.test(namespace)) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) {
    throw new OpenBaoConfigurationError();
  }

  let address: URL;
  try {
    address = new URL(rawAddress);
  } catch {
    throw new OpenBaoConfigurationError();
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
  if ((address.protocol !== "https:" && !(nodeEnv !== "production" && loopback && address.protocol === "http:")) ||
      address.username || address.password || address.search || address.hash ||
      (address.pathname !== "/" && address.pathname !== "")) {
    throw new OpenBaoConfigurationError();
  }

  return {
    address: address.origin,
    token,
    mountPath,
    keyName,
    ...(namespace ? { namespace } : {}),
    timeoutMs
  };
}

function contextAad(context: CredentialKeyContext): string {
  return Buffer.from(JSON.stringify([
    context.tenantId,
    context.connectionId,
    context.credentialId,
    context.credentialScope,
    context.ownerUserId
  ]), "utf8").toString("base64");
}

function parseCiphertextVersion(ciphertext: string): string {
  const match = /^vault:v([1-9][0-9]*):[A-Za-z0-9+/=]+$/.exec(ciphertext);
  if (!match?.[1]) throw new CredentialEncryptionError("INVALID_CIPHERTEXT");
  return `v${match[1]}`;
}

/** OpenBao Transit stores DEK wrapping keys; only Transit ciphertext is persisted by the application. */
export class OpenBaoTransitAdapter implements KeyEncryptionPort {
  private readonly keyId: string;

  constructor(
    private readonly config: OpenBaoTransitConfig,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.keyId = `${KEY_ID_PREFIX}${config.mountPath}/${config.keyName}`;
  }

  private endpoint(path: string): string {
    return `${this.config.address}/v1/${path}`;
  }

  private async request<T>(
    path: string,
    method: "GET" | "POST",
    body?: Record<string, unknown>,
    acceptedStatuses: number[] = [],
    requireData = true,
    authToken = this.config.token
  ): Promise<OpenBaoResponse<T>> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint(path), {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(this.config.timeoutMs),
        headers: {
          accept: "application/json",
          "x-vault-token": authToken,
          ...(this.config.namespace ? { "x-vault-namespace": this.config.namespace } : {}),
          ...(body ? { "content-type": "application/json" } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
    } catch {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }

    if (!response.ok && !acceptedStatuses.includes(response.status)) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    let payload: OpenBaoResponse<T>;
    try {
      payload = await response.json() as OpenBaoResponse<T>;
    } catch {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    if (payload.errors?.length || (requireData && !payload.data)) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    return payload;
  }

  private async readKeyInfo(): Promise<OpenBaoTransitKeyInfo> {
    const path = `${this.config.mountPath}/keys/${encodeURIComponent(this.config.keyName)}`;
    const response = await this.request<TransitKeyData>(path, "GET");
    const data = response.data;
    if (!data) throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    const versions = Object.keys(data.keys ?? {})
      .map(Number)
      .filter((version) => Number.isSafeInteger(version) && version > 0)
      .sort((a, b) => a - b);
    const latestVersion = data.latest_version ?? versions.at(-1);
    const minDecryptionVersion = data.min_decryption_version;
    if (data.type !== "aes256-gcm96" || data.derived !== false ||
        data.supports_encryption !== true || data.supports_decryption !== true ||
        data.deletion_allowed !== false || data.exportable !== false ||
        data.allow_plaintext_backup !== false ||
        !Number.isSafeInteger(latestVersion) || !latestVersion ||
        !versions.includes(latestVersion) || !versions.includes(1) ||
        !Number.isSafeInteger(minDecryptionVersion) || minDecryptionVersion! < 0 || minDecryptionVersion! > 1) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    return {
      keyId: this.keyId,
      latestVersion,
      minDecryptionVersion: minDecryptionVersion!,
      keyVersions: versions
    };
  }

  /** /sys/health is top-level JSON; 429 and 473 indicate healthy standby states. */
  async assertReady(): Promise<OpenBaoTransitKeyInfo> {
    const health = await this.request<{ initialized?: boolean; sealed?: boolean }>(
      "sys/health", "GET", undefined, [429, 473], false
    );
    const healthData = health.data ?? health as unknown as {
      initialized?: boolean;
      sealed?: boolean;
    };
    if (healthData.initialized !== true || healthData.sealed !== false) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    return this.readKeyInfo();
  }

  async getKeyInfo(): Promise<OpenBaoTransitKeyInfo> {
    return this.readKeyInfo();
  }

  async rotateKey(operatorToken: string): Promise<OpenBaoTransitKeyInfo> {
    if (!operatorToken || /\s/.test(operatorToken) || operatorToken === this.config.token) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    const before = await this.readKeyInfo();
    await this.request(
      `${this.config.mountPath}/keys/${encodeURIComponent(this.config.keyName)}/rotate`,
      "POST", {}, [], true, operatorToken
    );
    const after = await this.readKeyInfo();
    if (after.latestVersion <= before.latestVersion) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    return after;
  }

  async wrapKey(dek: Buffer, context: CredentialKeyContext): Promise<WrappedDataKey> {
    if (!Buffer.isBuffer(dek) || dek.length !== DEK_BYTES) {
      throw new CredentialEncryptionError("INVALID_CIPHERTEXT");
    }
    const response = await this.request<{ ciphertext?: string }>(
      `${this.config.mountPath}/encrypt/${encodeURIComponent(this.config.keyName)}`,
      "POST",
      { plaintext: dek.toString("base64"), associated_data: contextAad(context) }
    );
    const data = response.data;
    if (!data || typeof data.ciphertext !== "string") {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    return {
      encryptedDek: Buffer.from(data.ciphertext, "utf8"),
      kmsKeyId: this.keyId,
      keyVersion: parseCiphertextVersion(data.ciphertext)
    };
  }

  async unwrapKey(wrapped: WrappedDataKey, context: CredentialKeyContext): Promise<Buffer> {
    if (wrapped.kmsKeyId !== this.keyId || !Buffer.isBuffer(wrapped.encryptedDek)) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    const ciphertext = wrapped.encryptedDek.toString("utf8");
    const version = parseCiphertextVersion(ciphertext);
    if (version !== wrapped.keyVersion) {
      throw new CredentialEncryptionError("INVALID_CIPHERTEXT");
    }
    const response = await this.request<{ plaintext?: string }>(
      `${this.config.mountPath}/decrypt/${encodeURIComponent(this.config.keyName)}`,
      "POST",
      { ciphertext, associated_data: contextAad(context) }
    );
    const data = response.data;
    if (!data || typeof data.plaintext !== "string") {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    const dek = Buffer.from(data.plaintext, "base64");
    if (dek.length !== DEK_BYTES) {
      dek.fill(0);
      throw new CredentialEncryptionError("DECRYPTION_FAILED");
    }
    return dek;
  }

  /** Rewrap is performed inside OpenBao so the DEK never leaves Transit during key rotation. */
  async rewrapKey(wrapped: WrappedDataKey, context: CredentialKeyContext): Promise<WrappedDataKey> {
    if (wrapped.kmsKeyId !== this.keyId || !Buffer.isBuffer(wrapped.encryptedDek)) {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    const ciphertext = wrapped.encryptedDek.toString("utf8");
    if (parseCiphertextVersion(ciphertext) !== wrapped.keyVersion) {
      throw new CredentialEncryptionError("INVALID_CIPHERTEXT");
    }
    const response = await this.request<{ ciphertext?: string }>(
      `${this.config.mountPath}/rewrap/${encodeURIComponent(this.config.keyName)}`,
      "POST",
      { ciphertext, associated_data: contextAad(context) }
    );
    const data = response.data;
    if (!data || typeof data.ciphertext !== "string") {
      throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    }
    return {
      encryptedDek: Buffer.from(data.ciphertext, "utf8"),
      kmsKeyId: this.keyId,
      keyVersion: parseCiphertextVersion(data.ciphertext)
    };
  }
}

/** Shared provider factory; AWS KMS can implement the same KeyEncryptionPort later. */
export async function createConfiguredKeyEncryption(
  env: Record<string, string | undefined> = process.env
): Promise<KeyEncryptionPort> {
  const provider = env.CREDENTIAL_ENCRYPTION_PROVIDER?.trim();
  if (provider === "openbao-transit") {
    const adapter = new OpenBaoTransitAdapter(parseOpenBaoTransitConfig(env, env.NODE_ENV));
    await adapter.assertReady();
    return adapter;
  }
  if (env.NODE_ENV !== "production" &&
      (provider === "local-development" || (!provider && env.CREDENTIAL_MASTER_KEY_BASE64))) {
    const encoded = env.CREDENTIAL_MASTER_KEY_BASE64;
    if (!encoded) throw new CredentialEncryptionError("KEY_UNAVAILABLE");
    const key = Buffer.from(encoded, "base64");
    try {
      return new LocalDevelopmentKeyEncryption(key);
    } finally {
      key.fill(0);
    }
  }
  throw new CredentialEncryptionError("KEY_UNAVAILABLE");
}
