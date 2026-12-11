import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CredentialEncryptionError, encryptCredential, decryptCredential, rewrapCredentialDataKey
} from "../apps/web/src/modules/credentials/credential-crypto.js";
import {
  OpenBaoConfigurationError, OpenBaoTransitAdapter, parseOpenBaoTransitConfig,
  createConfiguredKeyEncryption
} from "../apps/web/src/modules/credentials/openbao-transit-adapter.js";

const context = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  connectionId: "00000000-0000-4000-8000-000000000002",
  credentialId: "00000000-0000-4000-8000-000000000003",
  credentialScope: "personal" as const,
  ownerUserId: "00000000-0000-4000-8000-000000000004"
};
const config = () => parseOpenBaoTransitConfig({
  NODE_ENV: "test",
  OPENBAO_ADDR: "https://bao.example.internal:8200",
  OPENBAO_TOKEN: "test-token",
  OPENBAO_TRANSIT_MOUNT: "transit",
  OPENBAO_TRANSIT_KEY: "mcp-credentials",
  OPENBAO_TIMEOUT_MS: "5000"
}, "test");
const keyData = (latest = 1) => ({
  type: "aes256-gcm96",
  derived: false,
  deletion_allowed: false,
  exportable: false,
  allow_plaintext_backup: false,
  supports_encryption: true,
  supports_decryption: true,
  latest_version: latest,
  min_decryption_version: 1,
  keys: Object.fromEntries(Array.from({ length: latest }, (_, index) => [String(index + 1), 1]))
});

test("BE-05 validates OpenBao address, token, key and TLS settings", () => {
  assert.equal(config().mountPath, "transit");
  assert.throws(() => parseOpenBaoTransitConfig({
    NODE_ENV: "production",
    OPENBAO_ADDR: "http://bao.example.internal:8200",
    OPENBAO_TOKEN: "token",
    OPENBAO_TRANSIT_KEY: "mcp"
  }, "production"), OpenBaoConfigurationError);
  assert.throws(() => parseOpenBaoTransitConfig({
    NODE_ENV: "test",
    OPENBAO_ADDR: "https://bao.example.internal:8200",
    OPENBAO_TOKEN: "token",
    OPENBAO_TRANSIT_KEY: "../unsafe"
  }, "test"), OpenBaoConfigurationError);
});

test("BE-05 checks OpenBao health and requires a non-exportable AES-256 Transit key", async () => {
  const calls: string[] = [];
  const adapter = new OpenBaoTransitAdapter(config(), async (input, init) => {
    calls.push(String(input));
    assert.equal(new Headers(init?.headers).get("x-vault-token"), "test-token");
    if (String(input).endsWith("/v1/sys/health")) {
      return Response.json({ initialized: true, sealed: false });
    }
    return Response.json({ data: keyData() });
  });
  const info = await adapter.assertReady();
  assert.equal(info.latestVersion, 1);
  assert.deepEqual(calls, [
    "https://bao.example.internal:8200/v1/sys/health",
    "https://bao.example.internal:8200/v1/transit/keys/mcp-credentials"
  ]);
});

test("BE-05 wraps and unwraps DEKs with stable tenant/credential associated data", async () => {
  const dek = Buffer.alloc(32, 9);
  let associatedData = "";
  const adapter = new OpenBaoTransitAdapter(config(), async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, string> : {};
    if (url.endsWith("/encrypt/mcp-credentials")) {
      associatedData = body.associated_data ?? "";
      assert.equal(Buffer.from(body.plaintext ?? "", "base64").toString("hex"), dek.toString("hex"));
      return Response.json({ data: { ciphertext: "vault:v2:YWJj" } });
    }
    if (url.endsWith("/decrypt/mcp-credentials")) {
      assert.equal(body.associated_data, associatedData);
      return Response.json({ data: { plaintext: dek.toString("base64") } });
    }
    throw new Error("unexpected endpoint");
  });
  const wrapped = await adapter.wrapKey(dek, context);
  assert.equal(wrapped.keyVersion, "v2");
  assert.equal((await adapter.unwrapKey(wrapped, context)).toString("hex"), dek.toString("hex"));
  await assert.rejects(adapter.unwrapKey({ ...wrapped, keyVersion: "v1" }, context), CredentialEncryptionError);
});

test("BE-05 rotates the Transit key and rewraps ciphertext server-side", async () => {
  let latest = 1;
  const adapter = new OpenBaoTransitAdapter(config(), async (input, init) => {
    const url = String(input);
    if (url.endsWith("/keys/mcp-credentials")) {
      return Response.json({ data: keyData(latest) });
    }
    if (url.endsWith("/keys/mcp-credentials/rotate")) {
      assert.equal(new Headers(init?.headers).get("x-vault-token"), "operator-token");
      latest += 1;
      return Response.json({ data: {} });
    }
    if (url.endsWith("/rewrap/mcp-credentials")) {
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      assert.equal(body.ciphertext, "vault:v1:YWJj");
      return Response.json({ data: { ciphertext: "vault:v2:ZGVm" } });
    }
    throw new Error("unexpected endpoint");
  });
  const before = await adapter.getKeyInfo();
  await assert.rejects(adapter.rotateKey("test-token"), CredentialEncryptionError);
  const after = await adapter.rotateKey("operator-token");
  assert.equal(after.latestVersion, before.latestVersion + 1);
  const wrapped = await rewrapCredentialDataKey(
    Buffer.from("vault:v1:YWJj"), before.keyId, "v1", context, adapter, adapter
  );
  assert.equal(wrapped.keyVersion, "v2");
});

test("BE-05 fails closed and does not expose OpenBao error details", async () => {
  const adapter = new OpenBaoTransitAdapter(config(), async () => {
    throw new Error("sensitive upstream response and token");
  });
  await assert.rejects(adapter.wrapKey(Buffer.alloc(32), context), (error: unknown) =>
    error instanceof CredentialEncryptionError &&
    error.code === "KEY_UNAVAILABLE" &&
    !error.message.includes("sensitive"));
});

test("BE-05 rejects missing production KMS configuration without local fallback", async () => {
  await assert.rejects(createConfiguredKeyEncryption({
    NODE_ENV: "production",
    CREDENTIAL_MASTER_KEY_BASE64: Buffer.alloc(32, 1).toString("base64")
  }), (error: unknown) => error instanceof CredentialEncryptionError && error.code === "KEY_UNAVAILABLE");
});

test("BE-05 full envelope encryption remains compatible with OpenBao Transit", async () => {
  let wrappedDek = "";
  const adapter = new OpenBaoTransitAdapter(config(), async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, string> : {};
    if (url.endsWith("/encrypt/mcp-credentials")) {
      wrappedDek = body.plaintext ?? "";
      return Response.json({ data: { ciphertext: "vault:v1:YWJj" } });
    }
    if (url.endsWith("/decrypt/mcp-credentials")) {
      assert.ok(body.associated_data);
      return Response.json({ data: { plaintext: wrappedDek } });
    }
    throw new Error("unexpected endpoint");
  });
  const encrypted = await encryptCredential(Buffer.from("business-token"), context, adapter);
  assert.equal((await decryptCredential(encrypted, context, adapter)).toString(), "business-token");
});

test("BE-05 rejects a Transit key policy that disables historical decryption", async () => {
  const adapter = new OpenBaoTransitAdapter(config(), async () => Response.json({
    data: { ...keyData(), min_decryption_version: 2 }
  }));
  await assert.rejects(adapter.assertReady(), CredentialEncryptionError);
});
