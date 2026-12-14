import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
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
    return (error as { code: string }).code;
  }
  const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
  const status = /HTTP (\d{3})/.exec(message)?.[1];
  if (status) return `HTTP_${status}`;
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
}

async function testOss(): Promise<void> {
  if (process.env.STORAGE_PROVIDER !== "oss") {
    skip("oss", "put-head-get-checksum-presign-delete", "STORAGE_PROVIDER_MUST_BE_OSS");
    return;
  }
  const required = ["STORAGE_BUCKET", "STORAGE_REGION", "STORAGE_ACCESS_KEY_ID", "STORAGE_ACCESS_KEY_SECRET"];
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length) {
    skip("oss", "put-head-get-checksum-presign-delete", `MISSING_ENV:${missing.join(",")}`);
    return;
  }

  await runCase("oss", "put-head-get-checksum-presign-delete", async () => {
    const storage = createObjectStorage(parseStorageConfig(process.env));
    assert.equal(storage.provider, "oss");
    const key = `ext-02-acceptance/${runId}/probe.txt`;
    const body = Buffer.from(`EXT-02 OSS smoke test ${runId}\n`, "utf8");
    const expectedSha256 = createHash("sha256").update(body).digest("hex");
    let uploadAttempted = false;
    try {
      uploadAttempted = true;
      const stored = await storage.put({
        key,
        body,
        contentType: "text/plain",
        metadata: { purpose: "ext-02-acceptance", runId }
      });
      assert.equal(stored.sizeBytes, body.byteLength);
      assert.equal(stored.checksumSha256, expectedSha256);

      const headed = await storage.head(key);
      assert.ok(headed);
      assert.equal(headed.sizeBytes, body.byteLength);
      assert.equal(headed.checksumSha256, expectedSha256);

      const downloaded = await storage.get(key);
      assert.deepEqual(Buffer.from(downloaded.body), body);
      assert.equal(createHash("sha256").update(downloaded.body).digest("hex"), expectedSha256);

      const signedUrl = await storage.signedDownloadUrl(key, 900);
      const signedResponse = await fetch(signedUrl, { method: "GET", redirect: "error" });
      assert.equal(signedResponse.status, 200);
      const signedBody = Buffer.from(await signedResponse.arrayBuffer());
      assert.deepEqual(signedBody, body);
      signedBody.fill(0);
    } finally {
      if (uploadAttempted) {
        await storage.delete(key);
        assert.equal(await storage.head(key), null);
      }
      body.fill(0);
    }
  });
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
