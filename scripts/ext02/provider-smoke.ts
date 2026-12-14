import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { QwenProvider } from "../../adapters/model-providers/src/qwen.js";
import {
  OpenBaoTransitAdapter,
  parseOpenBaoTransitConfig
} from "../../apps/web/src/modules/credentials/openbao-transit-adapter.js";
import {
  decryptCredential,
  encryptCredential,
  type CredentialKeyContext
} from "../../apps/web/src/modules/credentials/credential-crypto.js";
import { createObjectStorage, parseStorageConfig } from "../../packages/storage/src/factory.js";
import { createOssClient } from "../../packages/storage/src/oss-object-storage.js";

type CaseResult = {
  provider: string;
  case: string;
  status: "PASS" | "FAIL" | "SKIP";
  durationMs: number;
  detail?: string;
};

const results: CaseResult[] = [];
const runId = `ext02-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomUUID().slice(0, 8)}`;

function safeError(error: unknown): string {
  if (error && typeof error === "object" && "code" in error &&
      typeof (error as { code?: unknown }).code === "string") {
    const code = (error as { code: string }).code;
    const normalized = code.toLowerCase();
    if (normalized === "accessdenied") return "ACCESS_DENIED";
    if (normalized === "nosuchbucket") return "BUCKET_NOT_FOUND";
    if (normalized === "invalidaccesskeyid") return "INVALID_ACCESS_KEY_ID";
    if (normalized === "signaturedoesnotmatch") return "SIGNATURE_MISMATCH";
    return code;
  }
  const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
  const status = /HTTP (\d{3})/.exec(message)?.[1];
  if (status) return `HTTP_${status}`;
  if (/AccessDenied/i.test(message)) return "ACCESS_DENIED";
  if (/EXPIRED_SIGNATURE_NOT_REJECTED/.test(message)) return "EXPIRED_SIGNATURE_ACCEPTED";
  if (/NoSuchBucket/i.test(message)) return "BUCKET_NOT_FOUND";
  if (/InvalidAccessKeyId/i.test(message)) return "INVALID_ACCESS_KEY_ID";
  if (/SignatureDoesNotMatch/i.test(message)) return "SIGNATURE_MISMATCH";
  if (/timeout|timed out|abort/i.test(message)) return "TIMEOUT_OR_ABORT";
  if (/credential|key|token|authorization/i.test(message)) return "CREDENTIAL_OR_AUTH_ERROR";
  if (/endpoint|url|network|fetch|connect/i.test(message)) return "NETWORK_OR_ENDPOINT_ERROR";
  return "REQUEST_FAILED";
}

async function runCase(provider: string, name: string, action: () => Promise<void>): Promise<void> {
  const started = Date.now();
  try {
    await action();
    results.push({ provider, case: name, status: "PASS", durationMs: Date.now() - started });
  } catch (error) {
    results.push({
      provider, case: name, status: "FAIL", durationMs: Date.now() - started,
      detail: safeError(error)
    });
  }
}

function skip(provider: string, name: string, reason: string): void {
  results.push({ provider, case: name, status: "SKIP", durationMs: 0, detail: reason });
}

function isOssAccessDenied(error: unknown): boolean {
  if (error && typeof error === "object") {
    const value = error as { status?: unknown; statusCode?: unknown; code?: unknown };
    if (value.status === 403 || value.statusCode === 403 || value.code === "AccessDenied") return true;
  }
  return error instanceof Error && /AccessDenied|HTTP 403/i.test(error.message);
}

async function testOpenBao(): Promise<void> {
  const required = ["OPENBAO_ADDR", "OPENBAO_TOKEN", "OPENBAO_TRANSIT_KEY"] as const;
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length) {
    skip("openbao", "transit-wrap-unwrap-aad", `MISSING_ENV:${missing.join(",")}`);
    return;
  }

  await runCase("openbao", "transit-health-key-wrap-unwrap-aad", async () => {
    const config = parseOpenBaoTransitConfig(process.env, process.env.NODE_ENV ?? "development");
    const adapter = new OpenBaoTransitAdapter(config);
    const info = await adapter.assertReady();
    assert.ok(info.latestVersion >= 1);
    assert.ok(info.keyVersions.includes(info.latestVersion));

    const context: CredentialKeyContext = {
      tenantId: randomUUID(),
      connectionId: randomUUID(),
      credentialId: randomUUID(),
      credentialScope: "tenant_shared",
      ownerUserId: null
    };
    const plaintext = Buffer.from(`ext02-provider-smoke:${runId}`, "utf8");
    const encrypted = await encryptCredential(plaintext, context, adapter);
    const decrypted = await decryptCredential(encrypted, context, adapter);
    assert.deepEqual(decrypted, plaintext);
    decrypted.fill(0);

    await assert.rejects(
      decryptCredential(encrypted, { ...context, tenantId: randomUUID() }, adapter)
    );
    plaintext.fill(0);
  });

  if (process.env.OPENBAO_DENIED_TEST_TOKEN?.trim()) {
    await runCase("openbao", "restricted-token-denied", async () => {
      const config = parseOpenBaoTransitConfig({
        ...process.env,
        OPENBAO_TOKEN: process.env.OPENBAO_DENIED_TEST_TOKEN
      }, process.env.NODE_ENV ?? "development");
      const endpoint = `${config.address}/v1/${config.mountPath}/keys/${encodeURIComponent(config.keyName)}`;
      const response = await fetch(endpoint, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(config.timeoutMs),
        headers: {
          "x-vault-token": config.token,
          ...(config.namespace ? { "x-vault-namespace": config.namespace } : {})
        }
      });
      assert.equal(response.status, 403);
    });
  } else {
    skip("openbao", "restricted-token-denied", "OPENBAO_DENIED_TEST_TOKEN_NOT_SET");
  }

  const rotationKey = process.env.OPENBAO_ROTATION_TEST_KEY?.trim();
  const rotationAppToken = process.env.OPENBAO_ROTATION_TEST_APP_TOKEN?.trim();
  const rotationOperatorToken = process.env.OPENBAO_ROTATION_TEST_OPERATOR_TOKEN?.trim();
  if (rotationKey && rotationAppToken && rotationOperatorToken) {
    await runCase("openbao", "key-rotation-old-decrypt-rewrap-new-version", async () => {
      assert.notEqual(
        rotationKey,
        process.env.OPENBAO_TRANSIT_KEY?.trim(),
        "Rotation tests must use a dedicated key, never the application credential key"
      );
      const config = parseOpenBaoTransitConfig({
        ...process.env,
        OPENBAO_TOKEN: rotationAppToken,
        OPENBAO_TRANSIT_KEY: rotationKey
      }, process.env.NODE_ENV ?? "development");
      const adapter = new OpenBaoTransitAdapter(config);
      const operatorToken = rotationOperatorToken;
      assert.notEqual(operatorToken, rotationAppToken);
      const context: CredentialKeyContext = {
        tenantId: randomUUID(),
        connectionId: randomUUID(),
        credentialId: randomUUID(),
        credentialScope: "tenant_shared",
        ownerUserId: null
      };
      const dek = randomBytes(32);
      let oldDek: Buffer | undefined;
      let oldDekAfterRotation: Buffer | undefined;
      let newDek: Buffer | undefined;
      try {
        const before = await adapter.getKeyInfo();
        const wrappedBefore = await adapter.wrapKey(dek, context);
        assert.equal(wrappedBefore.keyVersion, `v${before.latestVersion}`);
        oldDek = await adapter.unwrapKey(wrappedBefore, context);
        assert.deepEqual(oldDek, dek);

        const after = await adapter.rotateKey(operatorToken);
        assert.ok(after.latestVersion > before.latestVersion, "OpenBao key version did not advance");

        oldDekAfterRotation = await adapter.unwrapKey(wrappedBefore, context);
        assert.deepEqual(oldDekAfterRotation, dek, "Ciphertext from the previous key version must remain decryptable");

        const rewrapped = await adapter.rewrapKey(wrappedBefore, context);
        assert.equal(rewrapped.keyVersion, `v${after.latestVersion}`);
        newDek = await adapter.unwrapKey(rewrapped, context);
        assert.deepEqual(newDek, dek, "Rewrapped DEK must decrypt to the original bytes");
      } finally {
        dek.fill(0);
        oldDek?.fill(0);
        oldDekAfterRotation?.fill(0);
        newDek?.fill(0);
      }
    });
  } else {
    skip(
      "openbao",
      "key-rotation-old-decrypt-rewrap-new-version",
      "SET_OPENBAO_ROTATION_TEST_KEY_APP_TOKEN_AND_OPERATOR_TOKEN"
    );
  }
}

async function testQwen(): Promise<void> {
  const rawApiKey = process.env.QWEN_API_KEY?.trim();
  if (!rawApiKey) {
    skip("qwen", "chat-completion", "QWEN_API_KEY_NOT_SET");
    return;
  }
  const apiKey = Buffer.from(rawApiKey, "utf8");
  const baseUrl = process.env.QWEN_BASE_URL?.trim() ||
    "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1";
  const model = process.env.QWEN_MODEL?.trim() || "qwen3.8-flash";
  await runCase("qwen", "chat-completion", async () => {
    const provider = new QwenProvider({
      apiKey,
      baseUrl,
      model,
      timeoutMs: Number(process.env.QWEN_TIMEOUT_MS ?? 20000)
    });
    const response = await provider.generate({
      messages: [{ role: "user", content: "Reply with the single word: OK" }],
      tools: []
    });
    assert.equal(response.finishReason, "stop");
    assert.ok(response.content?.trim());
  }).finally(() => apiKey.fill(0));

  if (process.env.QWEN_INVALID_KEY_TEST === "1") {
    await runCase("qwen", "invalid-api-key-rejected", async () => {
      const provider = new QwenProvider({
        apiKey: "ext02-invalid-test-key",
        baseUrl,
        model,
        timeoutMs: 15000
      });
      await assert.rejects(
        provider.generate({
          messages: [{ role: "user", content: "test" }],
          tools: []
        }),
        (error: unknown) => error instanceof Error && /HTTP (401|403)/.test(error.message)
      );
    });
  } else {
    skip("qwen", "invalid-api-key-rejected", "SET_QWEN_INVALID_KEY_TEST_1_TO_ENABLE");
  }

  if (process.env.QWEN_INVALID_MODEL_TEST === "1") {
    await runCase("qwen", "invalid-model-rejected", async () => {
      const provider = new QwenProvider({
        apiKey,
        baseUrl,
        model: `ext02-invalid-model-${randomUUID()}`,
        timeoutMs: 15000
      });
      await assert.rejects(
        provider.generate({ messages: [{ role: "user", content: "test" }], tools: [] }),
        (error: unknown) => error instanceof Error && /HTTP (400|404|422)/.test(error.message)
      );
    });
  } else {
    skip("qwen", "invalid-model-rejected", "SET_QWEN_INVALID_MODEL_TEST_1_TO_ENABLE");
  }

  if (process.env.QWEN_INVALID_ENDPOINT_TEST === "1") {
    await runCase("qwen", "invalid-endpoint-rejected", async () => {
      const invalidBase = new URL(baseUrl);
      invalidBase.pathname = `${invalidBase.pathname.replace(/\\/$/, "")}/__ext02_invalid_endpoint__`;
      const provider = new QwenProvider({
        apiKey,
        baseUrl: invalidBase.toString(),
        model,
        timeoutMs: 15000
      });
      await assert.rejects(
        provider.generate({ messages: [{ role: "user", content: "test" }], tools: [] }),
        (error: unknown) => error instanceof Error && /HTTP (400|404|405)/.test(error.message)
      );
    });
  } else {
    skip("qwen", "invalid-endpoint-rejected", "SET_QWEN_INVALID_ENDPOINT_TEST_1_TO_ENABLE");
  }

  if (process.env.QWEN_TIMEOUT_TEST === "1") {
    await runCase("qwen", "request-timeout", async () => {
      const provider = new QwenProvider({ apiKey, baseUrl, model, timeoutMs: 1 });
      await assert.rejects(
        provider.generate({ messages: [{ role: "user", content: "test" }], tools: [] }),
        (error: unknown) => error instanceof Error && /timeout|abort/i.test(`${error.name} ${error.message}`)
      );
    });
  } else {
    skip("qwen", "request-timeout", "SET_QWEN_TIMEOUT_TEST_1_TO_ENABLE");
  }
}

async function testOss(): Promise<void> {
  if (process.env.STORAGE_PROVIDER !== "oss") {
    skip("oss", "put", "STORAGE_PROVIDER_MUST_BE_OSS");
    return;
  }
  const required = ["STORAGE_BUCKET", "STORAGE_REGION", "STORAGE_ACCESS_KEY_ID", "STORAGE_ACCESS_KEY_SECRET"];
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length) {
    skip("oss", "put", `MISSING_ENV:${missing.join(",")}`);
    return;
  }

  const config = parseStorageConfig(process.env);
  if (config.provider !== "oss") throw new Error("OSS smoke requires OSS storage config");
  const storage = createObjectStorage(config);
  const client = createOssClient(config);
  assert.equal(storage.provider, "oss");

  const key = `ext-02-acceptance/${runId}/probe.txt`;
  const body = Buffer.from(`EXT-02 OSS smoke test ${runId}\n`, "utf8");
  const expectedSha256 = createHash("sha256").update(body).digest("hex");
  let uploadAttempted = false;
  let deleteVerified = false;
  let objectExists = false;

  async function stage<T>(name: string, action: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
    const started = Date.now();
    try {
      const value = await action();
      results.push({ provider: "oss", case: name, status: "PASS", durationMs: Date.now() - started });
      return { ok: true, value };
    } catch (error) {
      results.push({
        provider: "oss", case: name, status: "FAIL", durationMs: Date.now() - started,
        detail: safeError(error)
      });
      return { ok: false };
    }
  }

  try {
    uploadAttempted = true;
    const put = await stage("put", async () => {
      await client.put(key, body, {
        mime: "text/plain",
        meta: { purpose: "ext-02-acceptance", runId, sha256: expectedSha256 }
      });
    });

    const head = await stage("head", async () => {
      const value = await storage.head(key);
      assert.ok(value, "OSS object is missing after upload");
      assert.equal(value.sizeBytes, body.byteLength);
      assert.equal(value.checksumSha256, expectedSha256);
      objectExists = true;
      return value;
    });

    if (!put.ok && !head.ok) {
      skip("oss", "get-checksum", "PUT_AND_HEAD_FAILED");
      skip("oss", "presign-create", "OBJECT_NOT_CONFIRMED");
      skip("oss", "presign-download", "OBJECT_NOT_CONFIRMED");
    } else if (!head.ok) {
      skip("oss", "get-checksum", "HEAD_FAILED");
      skip("oss", "presign-create", "HEAD_FAILED");
      skip("oss", "presign-download", "HEAD_FAILED");
    } else {
      await stage("get-checksum", async () => {
        const response = await client.get(key);
        const downloadedBody = Buffer.from(response.content);
        try {
          assert.deepEqual(downloadedBody, body);
          assert.equal(createHash("sha256").update(downloadedBody).digest("hex"), expectedSha256);
          return downloadedBody.byteLength;
        } finally {
          downloadedBody.fill(0);
        }
      });

      const signed = await stage("presign-create", async () => {
        const url = await storage.signedDownloadUrl(key, 900);
        assert.ok(url.startsWith("https://"), "OSS signed URL must use HTTPS");
        return url;
      });

      if (signed.ok) {
        await stage("presign-download", async () => {
          const response = await fetch(signed.value, { method: "GET", redirect: "error" });
          assert.equal(response.status, 200);
          const signedBody = Buffer.from(await response.arrayBuffer());
          try {
            assert.deepEqual(signedBody, body);
          } finally {
            signedBody.fill(0);
          }
        });
      } else {
        skip("oss", "presign-download", "PRESIGN_CREATE_FAILED");
      }

      await stage("presign-expired-rejected", async () => {
        const expiredUrl = await storage.signedDownloadUrl(key, 1);
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const response = await fetch(expiredUrl, {
          method: "GET",
          redirect: "error",
          signal: AbortSignal.timeout(10000)
        });
        await response.body?.cancel();
        if (response.status !== 403) {
          throw new Error("EXPIRED_SIGNATURE_NOT_REJECTED");
        }
      });

      const deniedAccessKeyId = process.env.STORAGE_DENIED_ACCESS_KEY_ID?.trim();
      const deniedAccessKeySecret = process.env.STORAGE_DENIED_ACCESS_KEY_SECRET?.trim();
      if (deniedAccessKeyId && deniedAccessKeySecret) {
        await stage("restricted-ram-read-denied", async () => {
          const deniedClient = createOssClient({
            ...config,
            accessKeyId: deniedAccessKeyId,
            accessKeySecret: deniedAccessKeySecret
          });
          await assert.rejects(deniedClient.head(key), isOssAccessDenied);
        });
      } else {
        skip("oss", "restricted-ram-read-denied", "STORAGE_DENIED_ACCESS_KEY_ID_AND_SECRET_NOT_SET");
      }

    }

    if (objectExists || put.ok) {
      const deleted = await stage("delete", async () => {
        await client.delete(key);
      });
      if (deleted.ok) {
        const verified = await stage("delete-verify-head", async () => {
          const value = await storage.head(key);
          assert.equal(value, null, "OSS object still exists after delete");
        });
        deleteVerified = verified.ok;
      }
    } else {
      skip("oss", "delete", "OBJECT_NOT_CONFIRMED");
      skip("oss", "delete-verify-head", "OBJECT_NOT_CONFIRMED");
    }
  } finally {
    if (uploadAttempted && !deleteVerified) {
      const cleanupDelete = await stage("cleanup-delete", async () => {
        await client.delete(key);
      });
      const cleanupHead = await stage("cleanup-verify-head", async () => {
        const value = await storage.head(key);
        assert.equal(value, null, "OSS object remains after cleanup");
      });
      deleteVerified = cleanupDelete.ok && cleanupHead.ok;
      if (!deleteVerified) {
        process.stderr.write(
          `OSS cleanup incomplete for Run ID ${runId}; inspect only ext-02-acceptance/${runId}/ and remove it manually.\n`
        );
      }
    }
    body.fill(0);
  }
}
async function main(): Promise<void> {
  await testOpenBao();
  await testQwen();
  await testOss();
  const summary = {
    runId,
    results,
    totals: {
      pass: results.filter((item) => item.status === "PASS").length,
      fail: results.filter((item) => item.status === "FAIL").length,
      skip: results.filter((item) => item.status === "SKIP").length
    }
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (summary.totals.fail > 0) process.exitCode = 1;
}

await main();
