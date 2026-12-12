import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import { createDatabase, runMigrations, sql } from "../packages/database/src/index.js";
import { McpAuthorizationService } from "../apps/web/src/modules/authorization/mcp-authorization-service.js";
import { assertMcpAuthorization } from "../apps/web/src/server/internal-api.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

test("SEC lists tenant OAuth authorizations by role and revokes them immediately", {
  skip: !databaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `oauth_revocation_${process.pid}`;
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const clientId = randomUUID();
  const ownerAuthorizationId = randomUUID();
  const memberAuthorizationId = randomUUID();
  const secondMemberAuthorizationId = randomUUID();
  const now = new Date(Date.now() + 60 * 60 * 1000);
  const session = (userId: string) => ({
    sessionId: randomUUID(), userId, issuer: "https://auth.example.test/",
    subject: `auth0|${userId}`, displayName: "Test", emailSnapshot: null,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000)
  });

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await connection.db.execute(sql`insert into users (id, display_name) values
      (${ownerId}, 'OAuth Owner'), (${memberId}, 'OAuth Member')`);
    await connection.db.execute(sql`insert into tenants (id, name, slug, created_by) values
      (${tenantId}, 'OAuth Tenant', ${`oauth-${process.pid}`}, ${ownerId})`);
    await connection.db.execute(sql`insert into tenant_members
      (tenant_id, user_id, role, status, joined_at) values
      (${tenantId}, ${ownerId}, 'owner', 'active', now()),
      (${tenantId}, ${memberId}, 'member', 'active', now())`);
    await connection.db.execute(sql`insert into mcp_clients
      (id, owner_scope, tenant_id, external_client_id, client_name, registration_type, redirect_uris, status)
      values (${clientId}, 'platform', null, 'auth0-test-client', 'Auth0 Test Client',
        'pre_registered', '[]'::jsonb, 'active')`);
    await connection.db.execute(sql`insert into oauth_authorizations
      (id, tenant_id, user_id, mcp_client_id, authorization_server_issuer,
       resource_audience, scopes, expires_at)
      values
      (${ownerAuthorizationId}, ${tenantId}, ${ownerId}, ${clientId},
        'https://auth.example.test/', 'https://mcp.example.test/mcp',
        ARRAY['tools:read','tools:call'], ${now.toISOString()}::timestamptz),
      (${memberAuthorizationId}, ${tenantId}, ${memberId}, ${clientId},
        'https://auth.example.test/', 'https://mcp.example.test/mcp',
        ARRAY['tools:read'], ${now.toISOString()}::timestamptz),
      (${secondMemberAuthorizationId}, ${tenantId}, ${memberId}, ${clientId},
        'https://auth.example.test/', 'https://mcp.example.test/mcp',
        ARRAY['tools:read'], ${now.toISOString()}::timestamptz)`);

    const service = new McpAuthorizationService(connection.db);
    const owner = session(ownerId);
    const member = session(memberId);
    const memberClaims = {
      iss: "mcp-server",
      aud: "mcp-web-internal",
      serviceId: "mcp-server",
      tenantId,
      userId: memberId,
      issuer: "https://auth.example.test/",
      subject: `auth0|${memberId}`,
      clientId: "auth0-test-client",
      authorizationId: memberAuthorizationId,
      scopes: ["tools:read"],
      requestId: "oauth-revocation-introspection-test",
      method: "POST",
      path: "/internal/v1/mcp/authorization/introspect",
      bodySha256: "a".repeat(64),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60,
      jti: randomUUID()
    };

    await assertMcpAuthorization(connection.db, memberClaims, "tools:read");
    assert.equal((await service.list(owner, tenantId)).length, 3);
    assert.equal((await service.list(member, tenantId)).length, 2);

    await assert.rejects(
      service.revoke(member, tenantId, ownerAuthorizationId, "oauth-revoke-member-denied"),
      (error: unknown) => error instanceof Error &&
        "code" in error && error.code === "AUTHORIZATION_DENIED"
    );

    const selfRevoked = await service.revoke(member, tenantId, memberAuthorizationId, "oauth-self-revoke");
    assert.equal(selfRevoked.active, false);
    assert.ok(selfRevoked.revokedAt instanceof Date);
    await assert.rejects(
      assertMcpAuthorization(connection.db, memberClaims, "tools:read"),
      (error: unknown) => error instanceof Error && "code" in error &&
        error.code === "AUTHORIZATION_REVOKED"
    );

    const ownerRevoked = await service.revoke(owner, tenantId, secondMemberAuthorizationId, "oauth-owner-revoke");
    assert.equal(ownerRevoked.active, false);
    assert.ok(ownerRevoked.revokedAt instanceof Date);

    const repeated = await service.revoke(owner, tenantId, secondMemberAuthorizationId, "oauth-owner-revoke-again");
    assert.equal(repeated.revokedAt?.getTime(), ownerRevoked.revokedAt?.getTime());
    assert.equal((await service.list(member, tenantId)).every((item) => item.active === false), true);
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});
