import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import { createDatabase, runMigrations, sql, TenantRepository, type Database } from "../packages/database/src/index.js";
import type { PlatformSession } from "../apps/web/src/modules/identity/identity-service.js";
import { CredentialService } from "../apps/web/src/modules/credentials/credential-service.js";
import { LocalDevelopmentKeyEncryption } from "../apps/web/src/modules/credentials/credential-crypto.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

const sessionFor = (userId: string): PlatformSession => ({
  sessionId: randomUUID(), userId, issuer: "https://issuer.example.test",
  subject: `subject-${userId}`, displayName: "API-03 User", emailSnapshot: null,
  expiresAt: new Date(Date.now() + 60_000)
});

/** API-03 业务凭证：脱敏列表可见性、验证、替换、撤销与删除。 */
test("API-03 manages business credentials without exposing ciphertext", {
  skip: !databaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `api03_cred_${process.pid}`;
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const tenantId = randomUUID();
  const connectionId = randomUUID();
  let validationValid = true;

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await seed(connection.db, { ownerId, memberId, tenantId, connectionId });

    const service = new CredentialService(
      connection.db, new TenantRepository(connection.db),
      new LocalDevelopmentKeyEncryption(Buffer.alloc(32, 9), "test-kms", "test"),
      { validate: async () => ({ valid: validationValid, statusCode: validationValid ? 200 : 401 }) }
    );
    const owner = sessionFor(ownerId);
    const member = sessionFor(memberId);

    // 个人凭证 + 共享凭证；列表中不出现任何密文字段。
    const personal = await service.setCredential(owner, tenantId, connectionId,
      { scope: "personal", secret: "owner-personal-token" }, "req-1");
    const shared = await service.setCredential(owner, tenantId, connectionId,
      { scope: "tenant_shared", secret: "shared-token" }, "req-2");
    const ownerList = await service.listCredentials(owner, tenantId, connectionId, "req-3");
    assert.equal(ownerList.items.length, 2);
    for (const item of ownerList.items) {
      assert.equal("secretCiphertext" in item, false);
      assert.equal("encryptedDek" in item, false);
    }

    // Member 只看到共享凭证；Owner 的个人凭证不可见。
    const memberList = await service.listCredentials(member, tenantId, connectionId, "req-4");
    assert.deepEqual(memberList.items.map((item) => item.credentialId), [shared.credentialId]);

    // 验证把状态更新为 invalid，再恢复为 active。
    validationValid = false;
    const invalid = await service.validateCredential(owner, tenantId, personal.credentialId, "req-5");
    assert.deepEqual(invalid, { credentialId: personal.credentialId, status: "invalid", statusCode: 401 });
    validationValid = true;
    const valid = await service.validateCredential(owner, tenantId, shared.credentialId, "req-6");
    assert.deepEqual(valid, { credentialId: shared.credentialId, status: "active", statusCode: 200 });

    // 替换保持 scope，并撤销同 scope 的旧记录。
    const replaced = await service.replaceCredential(owner, tenantId, personal.credentialId,
      { secret: "owner-rotated-token" }, "req-7");
    assert.equal(replaced.scope, "personal");
    assert.notEqual(replaced.credentialId, personal.credentialId);

    // 撤销共享凭证需要 Owner/Admin；Member 被拒绝。
    await assert.rejects(
      service.revokeCredential(member, tenantId, connectionId, shared.credentialId, "req-8"),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "AUTHORIZATION_DENIED"
    );
    const located = await service.locateCredential(owner, tenantId, shared.credentialId, "req-9");
    assert.equal(located.connectionId, connectionId);
    const revoked = await service.revokeCredential(owner, tenantId, connectionId, shared.credentialId, "req-10");
    assert.equal(revoked.status, "revoked");
    await assert.rejects(
      service.validateCredential(owner, tenantId, shared.credentialId, "req-revoked-validate"),
      (error: unknown) => error instanceof Error && "code" in error &&
        error.code === "CREDENTIAL_REVOKED"
    );

    // 管理员不能替换其他成员的个人凭证，避免把凭证错误地落到自己名下。
    const memberPersonal = await service.setCredential(member, tenantId, connectionId,
      { scope: "personal", secret: "member-personal-token" }, "req-member-personal");
    await assert.rejects(
      service.replaceCredential(owner, tenantId, memberPersonal.credentialId,
        { secret: "admin-replacement" }, "req-member-replace"),
      (error: unknown) => error instanceof Error && "code" in error &&
        error.code === "AUTHORIZATION_DENIED"
    );

    // 删除只移除目标凭证，其他记录保留。
    await service.deleteCredential(owner, tenantId, personal.credentialId, "req-11");
    const afterDelete = await service.listCredentials(owner, tenantId, connectionId, "req-12");
    assert.equal(afterDelete.items.some((item) => item.credentialId === personal.credentialId), false);
    assert.equal(afterDelete.items.some((item) => item.credentialId === shared.credentialId), true);
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});

async function seed(database: Database, ids: {
  ownerId: string; memberId: string; tenantId: string; connectionId: string;
}): Promise<void> {
  await database.execute(sql`insert into users (id, display_name) values
    (${ids.ownerId}, 'API-03 Owner'), (${ids.memberId}, 'API-03 Member')`);
  await database.execute(sql`insert into tenants (id, name, slug, created_by)
    values (${ids.tenantId}, 'API-03', ${`api03-${process.pid}`}, ${ids.ownerId})`);
  await database.execute(sql`insert into tenant_members (tenant_id, user_id, role, status, joined_at) values
    (${ids.tenantId}, ${ids.ownerId}, 'owner', 'active', now()),
    (${ids.tenantId}, ${ids.memberId}, 'member', 'active', now())`);
  await database.execute(sql`insert into business_connections
    (id, tenant_id, name, system_type, environment, base_url, auth_type, created_by)
    values (${ids.connectionId}, ${ids.tenantId}, 'CRM', 'rest', 'production',
      'https://crm.example.test', 'bearer', ${ids.ownerId})`);
}