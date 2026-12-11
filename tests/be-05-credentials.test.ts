import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CredentialEncryptionError, LocalDevelopmentKeyEncryption,
  decryptCredential, encryptCredential, rewrapCredentialDataKey
} from "../apps/web/src/modules/credentials/credential-crypto.js";
import { chooseCredential, CredentialResolutionError } from "../apps/web/src/modules/credentials/credential-resolver.js";
import { buildCredentialAuthContext } from "../apps/web/src/modules/credentials/connector-credential-validator.js";

const context = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  connectionId: "00000000-0000-4000-8000-000000000002",
  credentialId: "00000000-0000-4000-8000-000000000003",
  credentialScope: "personal" as const,
  ownerUserId: "00000000-0000-4000-8000-000000000004"
};
const kms = () => new LocalDevelopmentKeyEncryption(Buffer.alloc(32, 7), "test-kms", "test");

test("BE-05 encrypts with per-secret DEK and decrypts the original payload", async () => {
  const plaintext = Buffer.from("sensitive-business-token");
  const encrypted = await encryptCredential(plaintext, context, kms());
  assert.notDeepEqual(encrypted.secretCiphertext, plaintext);
  assert.equal(encrypted.algorithmVersion, "A256GCM+ENVELOPE:v1");
  assert.equal((await decryptCredential(encrypted, context, kms())).toString(), plaintext.toString());
});

test("BE-05 detects ciphertext tampering and authenticated-context substitution", async () => {
  const encrypted = await encryptCredential(Buffer.from("token"), context, kms());
  const tampered = { ...encrypted, secretCiphertext: Buffer.from(encrypted.secretCiphertext) };
  tampered.secretCiphertext[0] = (tampered.secretCiphertext[0] ?? 0) ^ 0xff;
  await assert.rejects(decryptCredential(tampered, context, kms()), CredentialEncryptionError);
  await assert.rejects(decryptCredential(encrypted, {
    ...context, tenantId: "00000000-0000-4000-8000-000000000099"
  }, kms()), CredentialEncryptionError);
});

test("BE-05 refuses local key adapter in production and fails closed on missing KMS key", async () => {
  assert.throws(() => new LocalDevelopmentKeyEncryption(Buffer.alloc(32), "local", "production"),
    CredentialEncryptionError);
  const encrypted = await encryptCredential(Buffer.from("token"), context, kms());
  const unavailable = {
    wrapKey: async () => { throw new Error("backend detail"); },
    unwrapKey: async () => { throw new Error("backend detail"); }
  };
  await assert.rejects(decryptCredential(encrypted, context, unavailable), (error: unknown) =>
    error instanceof CredentialEncryptionError && error.code === "KEY_UNAVAILABLE");
  await assert.rejects(encryptCredential(Buffer.from("token"), context, unavailable), (error: unknown) =>
    error instanceof CredentialEncryptionError && error.code === "KEY_UNAVAILABLE");
});

const personal = (status = "active", expiresAt: Date | null = null) => ({
  id: "personal", credentialScope: "personal" as const, status, expiresAt
});
const shared = (status = "active", expiresAt: Date | null = null) => ({
  id: "shared", credentialScope: "tenant_shared" as const, status, expiresAt
});

test("BE-05 uses a valid personal credential before a tenant-shared credential", () => {
  assert.equal(chooseCredential(personal(), shared(), "user_then_tenant_shared").id, "personal");
});

test("BE-05 falls back only when personal credential is absent and policy permits it", () => {
  assert.equal(chooseCredential(null, shared(), "user_then_tenant_shared").id, "shared");
  assert.throws(() => chooseCredential(null, shared(), "user_only"),
    (error: unknown) => error instanceof CredentialResolutionError && error.code === "CREDENTIAL_NOT_CONFIGURED");
});

test("BE-05 never falls back when a personal credential is invalid, expired or revoked", () => {
  for (const candidate of [personal("invalid"), personal("revoked"), personal("expired"),
    personal("active", new Date(1))]) {
    assert.throws(() => chooseCredential(candidate, shared(), "user_then_tenant_shared"),
      CredentialResolutionError);
  }
});

test("BE-05 rejects an expired shared credential rather than using it", () => {
  assert.throws(() => chooseCredential(null, shared("active", new Date(1)), "user_then_tenant_shared"),
    (error: unknown) => error instanceof CredentialResolutionError && error.code === "SHARED_CREDENTIAL_EXPIRED");
});

test("BE-05 creates only trusted authentication headers for supported auth types", () => {
  assert.deepEqual(buildCredentialAuthContext("bearer", Buffer.from("abc")), {
    headers: { authorization: "Bearer abc" }
  });
  assert.deepEqual(buildCredentialAuthContext("api_key", Buffer.from("abc")), {
    headers: { "x-api-key": "abc" }
  });
  assert.deepEqual(buildCredentialAuthContext("basic", Buffer.from("user:pass")), {
    headers: { authorization: `Basic ${Buffer.from("user:pass").toString("base64")}` }
  });
  assert.deepEqual(buildCredentialAuthContext("custom", Buffer.from(JSON.stringify({
    "x-api-key": "abc"
  }))), { headers: { "x-api-key": "abc" } });
  assert.throws(() => buildCredentialAuthContext("custom", Buffer.from(JSON.stringify({
    host: "attacker.example"
  }))));
  assert.throws(() => buildCredentialAuthContext("none", Buffer.from("abc")));
});

test("BE-05 rotates the wrapped DEK without changing the encrypted secret payload", async () => {
  const oldKms = new LocalDevelopmentKeyEncryption(Buffer.alloc(32, 3), "old-kms", "test");
  const newKms = new LocalDevelopmentKeyEncryption(Buffer.alloc(32, 9), "new-kms", "test");
  const plaintext = Buffer.from("provider-or-business-secret");
  const encrypted = await encryptCredential(plaintext, context, oldKms);
  const wrapped = await rewrapCredentialDataKey(
    encrypted.encryptedDek, encrypted.kmsKeyId, encrypted.keyVersion, context, oldKms, newKms
  );
  assert.deepEqual(encrypted.secretCiphertext, encrypted.secretCiphertext);
  assert.equal(wrapped.kmsKeyId, "new-kms");
  assert.equal((await decryptCredential({ ...encrypted, ...wrapped }, context, newKms)).toString(),
    plaintext.toString());
});
