import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import { sql } from "../packages/database/src/index.js";
import { createDatabase } from "../packages/database/src/client.js";
import { runMigrations } from "../packages/database/src/migrations.js";
import { assertTenantExists, assertTenantMemberExists, assertUserExists, inspectIdentityTenantIntegrity, inspectSaasIntegrity } from "../packages/database/src/integrity.js";
import { withTenantContext, withUserContext, withPlatformAdminContext } from "../packages/database/src/tenant-context.js";
import { TenantRepository } from "../packages/database/src/repositories/tenant-repository.js";
import { BusinessConnectionRepository } from "../packages/database/src/repositories/business-connection-repository.js";
import { ToolRepository } from "../packages/database/src/repositories/tool-repository.js";
import { PlatformAdminRepository } from "../packages/database/src/repositories/platform-admin-repository.js";
import { TaskRepository, FileRepository, IdempotencyRepository, OutboxRepository, AuditLogRepository, UsageRepository, QuotaRepository } from "../packages/database/src/repositories/operations-repository.js";
import { ConnectionCredentialRepository, ModelProviderRepository, McpAuthorizationRepository } from "../packages/database/src/repositories/security-repository.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

/**
 * 使用无 SUPERUSER / 无 BYPASSRLS 的临时应用角色验证数据库策略，
 * 不依赖测试管理员账号本身的 RLS 绕过权限。
 */
test("PostgreSQL tenant RLS denies cross-tenant access and clears pooled context", {
  skip: !databaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `db03_rls_${process.pid}`;
  const roleName = `db03_app_${process.pid}`;
  let concurrentConnection: ReturnType<typeof createDatabase> | undefined;

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });

    const userA = String((await connection.client.unsafe(
      "insert into users (display_name) values ('DB-03 User A') returning id"
    ))[0]?.id);
    const userB = String((await connection.client.unsafe(
      "insert into users (display_name) values ('DB-03 User B') returning id"
    ))[0]?.id);
    const userC = String((await connection.client.unsafe(
      "insert into users (display_name) values ('DB-03 User C') returning id"
    ))[0]?.id);
    const tenantA = String((await connection.client.unsafe(
      `insert into tenants (name, slug, created_by) values ('Tenant A', 'db03-a-${process.pid}', '${userA}') returning id`
    ))[0]?.id);
    const tenantB = String((await connection.client.unsafe(
      `insert into tenants (name, slug, created_by) values ('Tenant B', 'db03-b-${process.pid}', '${userB}') returning id`
    ))[0]?.id);

    await connection.client.unsafe(
      `insert into tenant_members (tenant_id, user_id, role, status) values ('${tenantA}', '${userA}', 'owner', 'active'), ('${tenantA}', '${userB}', 'member', 'active'), ('${tenantB}', '${userB}', 'owner', 'active')`
    );
    await connection.client.unsafe(
      `insert into tenant_invitations (tenant_id, email_normalized, token_hash, expires_at, invited_by, created_at) values ('${tenantA}', 'a@example.test', decode('0102', 'hex'), now() + interval '1 day', '${userA}', now()), ('${tenantB}', 'b@example.test', decode('0304', 'hex'), now() + interval '1 day', '${userB}', now()), ('${tenantA}', 'c@example.test', decode('aabbccdd', 'hex'), now() + interval '1 day', '${userA}', now()), ('${tenantA}', 'd@example.test', decode('01020304', 'hex'), now() - interval '1 day', '${userA}', now() - interval '2 days')`
    );

    const healthy = await inspectIdentityTenantIntegrity(connection.db);
    assert.ok(healthy.every((entry) => entry.orphanCount === 0));

    const orphanUserId = "00000000-0000-4000-8000-000000000001";
    await connection.client.unsafe(
      `insert into external_identities (user_id, issuer, subject) values ('${orphanUserId}', 'https://orphan.example.test', 'db03-orphan')`
    );
    const orphanReport = await inspectIdentityTenantIntegrity(connection.db);
    assert.equal(
      orphanReport.find((entry) => entry.reference === "external_identities.user_id -> users.id")?.orphanCount,
      1
    );
    await connection.client.unsafe(
      "delete from external_identities where issuer = 'https://orphan.example.test'"
    );

    await connection.client.unsafe(
      `insert into platform_admins (user_id, granted_by, status) values ('${userA}', '${userA}', 'active')`
    );

    await connection.client.unsafe(`create role "${roleName}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await connection.client.unsafe(`grant usage on schema "${schemaName}" to "${roleName}"`);
    await connection.client.unsafe(`grant select, insert, update, delete on all tables in schema "${schemaName}" to "${roleName}"`);
    const roleFlags = await connection.client.unsafe(
      `select rolsuper, rolbypassrls from pg_roles where rolname = '${roleName}'`
    );
    assert.equal(roleFlags[0]?.rolsuper, false);
    assert.equal(roleFlags[0]?.rolbypassrls, false);

    await connection.client.unsafe(`set role "${roleName}"`);
    concurrentConnection = createDatabase({
      DATABASE_URL: databaseUrl,
      DB_POOL_MAX: "1",
      DB_IDLE_TIMEOUT_SECONDS: "5",
      DB_CONNECT_TIMEOUT_SECONDS: "5",
      DB_MAX_LIFETIME_SECONDS: "60"
    });
    await concurrentConnection.client.unsafe(`set search_path to "${schemaName}"`);
    await concurrentConnection.client.unsafe(`set role "${roleName}"`);

    // BE-06：平台管理员身份必须来自受控表记录，普通租户成员不能自行提升。
    const platformAdmins = new PlatformAdminRepository(connection.db);
    assert.equal(await platformAdmins.isActive(userA), true);
    assert.equal(await platformAdmins.isActive(userB), false);

    const platformToolId = randomUUID();
    const platformVersion = await withPlatformAdminContext(connection.db, userA, async (tx) => {
      const repository = new ToolRepository(tx, "");
      const [tool] = await repository.createPlatformTool({
        id: platformToolId, namespace: "platform-core", internalName: "health_check",
        externalName: "health_check", description: "Platform health check", riskLevel: "low", createdBy: userA
      });
      assert.ok(tool);
      return repository.createVersion(platformToolId, "platform", userA, {
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        executionConfig: {}, responseMapping: null, confirmationPolicy: {}, idempotencyPolicy: {}
      });
    });
    assert.equal(platformVersion.version, 1);
    const hiddenPlatformDraft = await withTenantContext(connection.db, tenantA, async (tx) =>
      new ToolRepository(tx, tenantA).getPlatformTool(platformToolId)
    );
    assert.equal(hiddenPlatformDraft.length, 0);
    await assert.rejects(
      withTenantContext(connection.db, tenantA, async (tx) =>
        new ToolRepository(tx, tenantA).createTenantTool({
          id: randomUUID(), namespace: "platform-core", internalName: "draft-shadow",
          externalName: "draft_shadow", description: "", riskLevel: "low", connectionId: null, createdBy: userA
        })
      ),
      /TOOL_NAMESPACE_RESERVED/
    );
    await withPlatformAdminContext(connection.db, userA, async (tx) => {
      await new ToolRepository(tx, "").publish(platformToolId, platformVersion.id, "platform", userA);
    });

    // 发布新版本后回滚旧版本：通过新增发布记录实现，不覆盖历史快照。
    const platformVersion2 = await withPlatformAdminContext(connection.db, userA, async (tx) => {
      const repository = new ToolRepository(tx, "");
      await repository.revokePublication(platformToolId, "platform");
      return repository.createVersion(platformToolId, "platform", userA, {
        inputSchema: { type: "object", properties: { verbose: { type: "boolean" } }, additionalProperties: false },
        executionConfig: {}, responseMapping: null, confirmationPolicy: {}, idempotencyPolicy: {}
      });
    });
    assert.equal(platformVersion2.version, 2);
    await withPlatformAdminContext(connection.db, userA, async (tx) => {
      const repository = new ToolRepository(tx, "");
      await repository.publish(platformToolId, platformVersion2.id, "platform", userA);
      await repository.publish(platformToolId, platformVersion.id, "platform", userA);
    });
    const publicationHistory = await withPlatformAdminContext(connection.db, userA, async (tx) =>
      tx.execute(sql`select tool_version_id, revoked_at from tool_publications where tool_id = ${platformToolId}`)
    );
    assert.equal(publicationHistory.length, 3);
    assert.equal(publicationHistory.filter((item) => item.revoked_at === null).length, 1);
    assert.equal(String(publicationHistory.find((item) => item.revoked_at === null)?.tool_version_id), platformVersion.id);
    const tenantVisiblePlatformHistory = await withTenantContext(connection.db, tenantA, async (tx) => ({
      versions: await tx.execute(sql`select id, version from tool_versions where tool_id = ${platformToolId}`),
      publications: await tx.execute(sql`select tool_version_id, revoked_at from tool_publications where tool_id = ${platformToolId}`)
    }));
    assert.equal(tenantVisiblePlatformHistory.versions.length, 1);
    assert.equal(Number(tenantVisiblePlatformHistory.versions[0]?.version), 1);
    assert.equal(tenantVisiblePlatformHistory.publications.length, 1);
    assert.equal(tenantVisiblePlatformHistory.publications[0]?.revoked_at, null);

    // 已发布版本快照和发布历史不可被覆盖或删除。
    await assert.rejects(
      withPlatformAdminContext(connection.db, userA, async (tx) =>
        tx.execute(sql`update tool_versions set input_schema = '{}'::jsonb where id = ${platformVersion.id}`)
      ),
      (error: unknown) => {
        const postgresError = error as { code?: string; cause?: { code?: string } };
        return postgresError.code === "55000" || postgresError.cause?.code === "55000";
      }
    );
    await assert.rejects(
      withPlatformAdminContext(connection.db, userA, async (tx) =>
        tx.execute(sql`delete from tool_publications where tool_id = ${platformToolId}`)
      ),
      (error: unknown) => {
        const postgresError = error as { code?: string; cause?: { code?: string } };
        return postgresError.code === "55000" || postgresError.cause?.code === "55000";
      }
    );

    await assert.rejects(
      withTenantContext(connection.db, tenantA, async (tx) =>
        new ToolRepository(tx, tenantA).createTenantTool({
          id: randomUUID(), namespace: "platform-core", internalName: "shadow",
          externalName: "shadow", description: "", riskLevel: "low", connectionId: null, createdBy: userA
        })
      ),
      /TOOL_NAMESPACE_RESERVED/
    );

    // 非管理员即使调用平台上下文 helper，也无法绕过 platform_admins RLS 授权。
    await assert.rejects(
      withPlatformAdminContext(connection.db, userB, async (tx) =>
        new ToolRepository(tx, "").createPlatformTool({
          id: randomUUID(), namespace: "forbidden-platform", internalName: "forbidden",
          externalName: "forbidden", description: "", riskLevel: "low", createdBy: userB
        })
      ),
      (error: unknown) => {
        const postgresError = error as { code?: string; cause?: { code?: string } };
        return postgresError.code === "42501" || postgresError.cause?.code === "42501";
      }
    );

    // Tenant 上下文不能创建平台工具；平台工具只对租户可读，不可由租户修改。
    await assert.rejects(
      withTenantContext(connection.db, tenantA, async (tx) =>
        new ToolRepository(tx, tenantA).createPlatformTool({
          id: randomUUID(), namespace: "tenant-forbidden-platform", internalName: "forbidden",
          externalName: "forbidden", description: "", riskLevel: "low", createdBy: userA
        })
      ),
      (error: unknown) => {
        const postgresError = error as { code?: string; cause?: { code?: string } };
        return postgresError.code === "42501" || postgresError.cause?.code === "42501";
      }
    );

    // 租户只能发现平台工具与本租户已发布工具；草稿、其他租户和禁用工具均不可发现。
    const registryTenantToolId = randomUUID();
    const tenantVersion = await withTenantContext(connection.db, tenantA, async (tx) => {
      const repository = new ToolRepository(tx, tenantA);
      const [tool] = await repository.createTenantTool({
        id: registryTenantToolId, namespace: "tenant-a", internalName: "tenant_lookup",
        externalName: "tenant_lookup", description: "Tenant A lookup", riskLevel: "low",
        connectionId: null, createdBy: userA
      });
      assert.ok(tool);
      return repository.createVersion(registryTenantToolId, "tenant", userA, {
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        executionConfig: {}, responseMapping: null, confirmationPolicy: {}, idempotencyPolicy: {}
      });
    });
    const tenantDraftDiscovery = await withTenantContext(connection.db, tenantA, async (tx) =>
      new ToolRepository(tx, tenantA).listDiscoverable()
    );
    assert.deepEqual(tenantDraftDiscovery.map((item) => item.id), [platformToolId]);
    await withTenantContext(connection.db, tenantA, async (tx) => {
      await new ToolRepository(tx, tenantA).publish(registryTenantToolId, tenantVersion.id, "tenant", userA);
    });
    const discoveredA = await withTenantContext(connection.db, tenantA, async (tx) =>
      new ToolRepository(tx, tenantA).listDiscoverable()
    );
    assert.deepEqual(discoveredA.map((item) => item.id).sort(), [platformToolId, registryTenantToolId].sort());
    const discoveredB = await withTenantContext(connection.db, tenantB, async (tx) =>
      new ToolRepository(tx, tenantB).listDiscoverable()
    );
    assert.deepEqual(discoveredB.map((item) => item.id), [platformToolId]);
    await withTenantContext(connection.db, tenantA, async (tx) => {
      await new ToolRepository(tx, tenantA).changeStatus(registryTenantToolId, "tenant", "disabled");
    });
    const afterDisable = await withTenantContext(connection.db, tenantA, async (tx) =>
      new ToolRepository(tx, tenantA).listDiscoverable()
    );
    assert.deepEqual(afterDisable.map((item) => item.id), [platformToolId]);

    // BE-03：应用角色可以在用户上下文中创建租户，并在同一事务自动建立首位 Owner。
    const tenantRepository = new TenantRepository(connection.db);
    const tenantCId = randomUUID();
    const createdTenant = await tenantRepository.createTenant({
      id: tenantCId, userId: userC, name: "Tenant C", slug: `db03-c-${process.pid}`
    });
    assert.equal(createdTenant.id, tenantCId);
    assert.equal(createdTenant.status, "active");
    const createdOwner = await tenantRepository.resolveMembership(userC, tenantCId);
    assert.equal(createdOwner?.role, "owner");
    assert.equal((await tenantRepository.listForUser(userC)).length, 1);
    await assert.rejects(
      tenantRepository.acceptInvitation({
        userId: userC, email: "d@example.test", tokenHash: Buffer.from("01020304", "hex")
      }),
      /TENANT_INVITATION_INVALID/
    );

    // 已是 active Owner 的用户不能通过旧邀请把自己降级为 Member。
    await assert.rejects(
      tenantRepository.acceptInvitation({
        userId: userA, email: "a@example.test", tokenHash: Buffer.from("0102", "hex")
      }),
      /ALREADY_TENANT_MEMBER/
    );

    // 邀请 Token 只能由指定邮箱的已认证用户接受，且消费与成员创建原子提交。
    await assert.rejects(
      tenantRepository.acceptInvitation({
        userId: userC, email: "wrong@example.test", tokenHash: Buffer.from("aabbccdd", "hex")
      }),
      /TENANT_INVITATION_INVALID/
    );
    const acceptedMember = await tenantRepository.acceptInvitation({
      userId: userC, email: "c@example.test", tokenHash: Buffer.from("aabbccdd", "hex")
    });
    assert.equal(acceptedMember.tenantId, tenantA);
    assert.equal(acceptedMember.role, "member");
    await assert.rejects(
      tenantRepository.acceptInvitation({
        userId: userC, email: "c@example.test", tokenHash: Buffer.from("aabbccdd", "hex")
      }),
      /TENANT_INVITATION_INVALID/
    );
    assert.deepEqual(
      (await tenantRepository.listForUser(userC)).map((item) => item.tenantId).sort(),
      [tenantA, tenantCId].sort()
    );

    // Owner 可提升成员；两个独立连接同时尝试转让给不同成员时，租户行锁保证只有一次成功。
    await tenantRepository.updateMemberRole(tenantA, acceptedMember.id, "admin", userA);
    const memberB = (await tenantRepository.listMembers(tenantA, userA)).find((item) => item.userId === userB);
    assert.ok(memberB);
    const competingTransfers = await Promise.allSettled([
      tenantRepository.transferOwnership(tenantA, acceptedMember.id, userA),
      new TenantRepository(concurrentConnection.db).transferOwnership(tenantA, memberB.memberId, userA)
    ]);
    assert.equal(competingTransfers.filter((result) => result.status === "fulfilled").length, 1);
    const rejectedTransfer = competingTransfers.find((result) => result.status === "rejected");
    assert.equal(rejectedTransfer?.status, "rejected");
    if (rejectedTransfer?.status === "rejected") assert.match(String(rejectedTransfer.reason), /OWNER_REQUIRED/);

    const tenantAMemberships = await Promise.all([
      tenantRepository.resolveMembership(userA, tenantA),
      tenantRepository.resolveMembership(userB, tenantA),
      tenantRepository.resolveMembership(userC, tenantA)
    ]);
    const newOwner = tenantAMemberships.find((membership) => membership?.role === "owner");
    assert.ok(newOwner);
    assert.equal(tenantAMemberships.filter((membership) => membership?.role === "owner").length, 1);
    assert.equal(tenantAMemberships.find((membership) => membership?.userId === userA)?.role, "admin");
    const newOwnerMember = (await tenantRepository.listMembers(tenantA, userA))
      .find((member) => member.userId === newOwner.userId);
    assert.ok(newOwnerMember);

    // Admin 不能移除 Owner、不能发出 Admin 邀请；最后一位 Owner 不可被移除。
    await assert.rejects(
      tenantRepository.removeMember(tenantA, newOwnerMember.memberId, userA),
      /AUTHORIZATION_DENIED/
    );
    await assert.rejects(
      tenantRepository.removeMember(tenantA, newOwnerMember.memberId, newOwner.userId),
      /LAST_OWNER_PROTECTED/
    );
    const adminInvitation = await tenantRepository.createInvitation({
      tenantId: tenantA, email: "d@example.test", role: "member",
      tokenHash: Buffer.from("deadbeef", "hex"), invitedBy: userA,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    await assert.rejects(
      tenantRepository.createInvitation({
        tenantId: tenantA, email: "e@example.test", role: "admin",
        tokenHash: Buffer.from("cafebabe", "hex"), invitedBy: userA,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
      }),
      /AUTHORIZATION_DENIED/
    );
    await tenantRepository.revokeInvitation(tenantA, adminInvitation.id, userA);

    // Owner 可以移除普通成员；成员撤销后，用户级上下文不能再解析该租户。
    const removableMembership = tenantAMemberships.find(
      (membership) => membership && membership.userId !== userA && membership.userId !== newOwner.userId
    );
    assert.ok(removableMembership);
    const removableMember = (await tenantRepository.listMembers(tenantA, newOwner.userId))
      .find((member) => member.userId === removableMembership.userId);
    assert.ok(removableMember);
    await tenantRepository.removeMember(tenantA, removableMember.memberId, newOwner.userId);
    assert.equal(await tenantRepository.resolveMembership(removableMembership.userId, tenantA), null);

    const missingContext = await connection.db.execute(
      sql`select count(*)::integer as count from tenants`
    );
    assert.equal(Number(missingContext[0]?.count), 0);

    // 租户尚未选定时，用户上下文只能读取自己的成员关系，不能读取租户主体或他人成员。
    const ownMemberships = await withUserContext(connection.db, userA, async (tx) => {
      const ownRows = await tx.execute(sql`select tenant_id, user_id from tenant_members`);
      const tenantRows = await tx.execute(sql`select id from tenants`);
      return { members: ownRows.map((row) => ({ tenantId: String(row.tenant_id), userId: String(row.user_id) })), tenants: tenantRows.length };
    });
    assert.deepEqual(ownMemberships.members, [{ tenantId: tenantA, userId: userA }]);
    assert.equal(ownMemberships.tenants, 1);
    assert.deepEqual(ownMemberships.members.map((item) => item.tenantId), [tenantA]);
    const afterUserContext = await connection.db.execute(sql`select id from tenant_members`);
    assert.equal(afterUserContext.length, 0);

    const visibleA = await withTenantContext(connection.db, tenantA, async (tx) => {
      await assertUserExists(tx, userA);
      await assertTenantExists(tx, tenantA);
      await assertTenantMemberExists(tx, userA);
      const tenants = await tx.execute(sql`select id from tenants`);
      const members = await tx.execute(sql`select id from tenant_members where status = 'active'`);
      const invitations = await tx.execute(sql`select id from tenant_invitations`);
      return { tenants: tenants.map((row) => String(row.id)), members: members.length, invitations: invitations.length };
    });
    assert.deepEqual(visibleA.tenants, [tenantA]);
    assert.equal(visibleA.members, 2);
    assert.equal(visibleA.invitations, 4);

    await withTenantContext(connection.db, tenantA, async (tx) => {
      const hidden = await tx.execute(sql`select id from tenants where id = ${tenantB}`);
      assert.equal(hidden.length, 0);
      const hiddenUpdate = await tx.execute(
        sql`update tenant_members set role = 'admin' where tenant_id = ${tenantB}`
      );
      assert.equal(hiddenUpdate.length, 0);
    });
    await assert.rejects(
      withTenantContext(connection.db, tenantA, async (tx) => {
        await tx.execute(
          sql`insert into tenant_members (tenant_id, user_id, role) values (${tenantB}, ${userB}, 'member')`
        );
      }),
      (error: unknown) => {
        const postgresError = error as { code?: string; cause?: { code?: string } };
        return postgresError.code === "42501" || postgresError.cause?.code === "42501";
      }
    );

    // 提交后上下文清除；复用同一条池连接也不会泄漏租户 A 的上下文。
    const afterCommit = await connection.db.execute(sql`select id from tenants`);
    assert.equal(afterCommit.length, 0);
    const visibleB = await withTenantContext(connection.db, tenantB, async (tx) => {
      const rows = await tx.execute(sql`select id from tenants`);
      return rows.map((row) => String(row.id));
    });
    assert.deepEqual(visibleB, [tenantB]);

    await assert.rejects(
      withTenantContext(connection.db, tenantA, async () => {
        throw new Error("force tenant rollback");
      }),
      /force tenant rollback/
    );
    const afterRollback = await connection.db.execute(sql`select id from tenants`);
    assert.equal(afterRollback.length, 0);

    // 独立连接并发处理不同租户，确保事务级上下文互不污染。
    const concurrent = await Promise.all([
      withTenantContext(connection.db, tenantA, async (tx) => {
        await tx.execute(sql`select pg_sleep(0.05)`);
        const rows = await tx.execute(sql`select id from tenants`);
        return rows.map((row) => String(row.id));
      }),
      withTenantContext(concurrentConnection.db, tenantB, async (tx) => {
        await tx.execute(sql`select pg_sleep(0.05)`);
        const rows = await tx.execute(sql`select id from tenants`);
        return rows.map((row) => String(row.id));
      })
    ]);
    assert.deepEqual(concurrent, [[tenantA], [tenantB]]);

    // DB-04：Repository 条件与 RLS 双重隔离；普通应用角色不能访问其他租户记录。
    const connectionA = await withTenantContext(connection.db, tenantA, async (tx) => {
      const repository = new BusinessConnectionRepository(tx, tenantA);
      const created = await repository.create({
        name: "DB-04 Test Connection",
        systemType: "rest",
        environment: "development",
        baseUrl: "https://api.example.test",
        authType: "bearer",
        fallbackPolicy: "user_only",
        timeoutMs: 5000,
        status: "active",
        createdBy: userA
      });
      assert.equal(created.length, 1);
      assert.equal(created[0]?.tenantId, tenantA);
      assert.equal((await repository.list()).length, 1);
      return created[0]!.id;
    });
    const hiddenConnection = await withTenantContext(connection.db, tenantB, async (tx) =>
      new BusinessConnectionRepository(tx, tenantB).getById(connectionA)
    );
    assert.equal(hiddenConnection.length, 0);

    const securityRecords = await withTenantContext(connection.db, tenantA, async (tx) => {
      const credentialRepo = new ConnectionCredentialRepository(tx, tenantA);
      const credential = (await credentialRepo.create({
        connectionId: connectionA, ownerUserId: userA, credentialScope: "personal",
        secretCiphertext: Buffer.from([1, 2, 3]), secretNonce: Buffer.from([4, 5, 6]),
        secretTag: Buffer.from([7, 8, 9]), encryptedDek: Buffer.from([10, 11, 12]),
        kmsKeyId: "kms/test-key", keyVersion: "v1", algorithmVersion: "aead-v1", status: "active"
      }))[0]!;
      assert.equal((await credentialRepo.bindPersonalCredential({
        connectionId: connectionA, userId: userA, credentialId: credential.id, status: "active"
      })).length, 1);

      const providerRepo = new ModelProviderRepository(tx, tenantA);
      const provider = (await providerRepo.createConfig({
        provider: "openai", displayName: "DB-04 Provider", model: "test-model", enabled: true,
        isDefault: true, personalFallbackPolicy: "disabled", timeoutMs: 60000,
        createdBy: userA
      }))[0]!;
      const providerCredential = (await providerRepo.createCredential({
        providerConfigId: provider.id, ownerUserId: null, credentialScope: "tenant_shared",
        secretCiphertext: Buffer.from([1]), secretNonce: Buffer.from([2]), secretTag: Buffer.from([3]),
        encryptedDek: Buffer.from([4]), kmsKeyId: "kms/test-key", keyVersion: "v1",
        algorithmVersion: "aead-v1", status: "pending_validation"
      }))[0]!;

      const mcpRepo = new McpAuthorizationRepository(tx, tenantA);
      const client = (await mcpRepo.createTenantClient({
        externalClientId: `db04-test-${process.pid}`, clientName: "DB-04 Test MCP Client",
        registrationType: "pre_registered", redirectUris: [], status: "active"
      }))[0]!;
      const authorization = (await mcpRepo.createAuthorization({
        userId: userA, mcpClientId: client.id, authorizationServerIssuer: "https://issuer.example.test",
        resourceAudience: "https://mcp.example.test", scopes: ["tools:read"],
        expiresAt: new Date(Date.now() + 60_000)
      }))[0]!;
      return { providerCredentialId: providerCredential.id, authorizationId: authorization.id };
    });
    const hiddenSecurity = await withTenantContext(connection.db, tenantB, async (tx) => ({
      providerCredentials: await tx.execute(sql`select id from model_provider_credentials where id = ${securityRecords.providerCredentialId}`),
      oauthAuthorizations: await tx.execute(sql`select id from oauth_authorizations where id = ${securityRecords.authorizationId}`)
    }));
    assert.equal(hiddenSecurity.providerCredentials.length, 0);
    assert.equal(hiddenSecurity.oauthAuthorizations.length, 0);

    const tenantToolId = await withTenantContext(connection.db, tenantA, async (tx) => {
      const repository = new ToolRepository(tx, tenantA);
      const created = await repository.createTenantTool({
        id: randomUUID(),
        namespace: "tenant-test",
        internalName: "db04_test_tool",
        externalName: "db04_test_tool",
        description: "DB-04 RLS repository test",
        riskLevel: "low",
        connectionId: null,
        createdBy: userA
      });
      assert.equal(created.length, 1);
      return created[0]!.id;
    });
    const hiddenTool = await withTenantContext(connection.db, tenantB, async (tx) =>
      tx.execute(sql`select id from tools where id = ${tenantToolId}`)
    );
    assert.equal(hiddenTool.length, 0);

    const tenantToolVersionId = await withTenantContext(connection.db, tenantA, async (tx) => {
      const version = await new ToolRepository(tx, tenantA).createVersion(
        tenantToolId, "tenant", userA, {
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          executionConfig: {}, responseMapping: null, confirmationPolicy: {}, idempotencyPolicy: {}
        }
      );
      return version.id;
    });

    // DB-04 第二批：任务、文件、幂等、Outbox、审计、用量和配额 Repository。
    const operations = await withTenantContext(connection.db, tenantA, async (tx) => {
      const taskRepo = new TaskRepository(tx, tenantA);
      const task = (await taskRepo.create({
        createdBy: userA,
        toolId: tenantToolId,
        toolVersionId: tenantToolVersionId,
        input: { safe: true }
      }))[0]!;
      const attempt = (await taskRepo.createAttempt({ taskId: task.id, attemptNumber: 1 }))[0]!;
      assert.equal((await taskRepo.getById(task.id)).length, 1);
      assert.equal((await taskRepo.finishAttempt(attempt.id, "succeeded")).length, 1);

      const fileRepo = new FileRepository(tx, tenantA);
      const file = (await fileRepo.create({
        ownerUserId: userA, taskId: task.id, storageProvider: "oss", bucket: "test-bucket",
        objectKey: `tenant-a/${task.id}/input.txt`, originalFilename: "input.txt",
        contentType: "text/plain", sizeBytes: 4, checksumSha256: "a".repeat(64)
      }))[0]!;

      const idempotency = new IdempotencyRepository(tx, tenantA);
      const idem = (await idempotency.create({
        scope: "tool.execute", idempotencyKey: "db04-test-key", requestHash: "b".repeat(64),
        expiresAt: new Date(Date.now() + 60_000)
      }))[0]!;
      assert.equal((await idempotency.get("tool.execute", "db04-test-key")).length, 1);
      assert.equal((await idempotency.complete(idem.id, { ok: true })).length, 1);

      const outbox = new OutboxRepository(tx, tenantA);
      const event = (await outbox.enqueue({
        aggregateType: "task", aggregateId: task.id, eventType: "task.created", payload: { taskId: task.id }
      }))[0]!;
      assert.equal((await outbox.claim(event.id)).length, 1);
      assert.equal((await outbox.markPublished(event.id)).length, 1);

      const audit = new AuditLogRepository(tx, tenantA);
      const log = (await audit.append({
        actorType: "user", actorUserId: userA, action: "task.create",
        resourceType: "task", resourceId: task.id, outcome: "success", metadata: { taskId: task.id }
      }))[0]!;
      assert.equal((await audit.list()).length, 1);
      const forbiddenAuditUpdate = await tx.execute(sql`update audit_logs set action = 'tampered' where id = ${log.id}`);
      assert.equal(forbiddenAuditUpdate.length, 0);

      const usage = new UsageRepository(tx, tenantA);
      await usage.record({
        subjectType: "tenant", metric: "tool_calls", quantity: 1, unit: "call",
        periodStart: new Date(Date.now() - 1000), periodEnd: new Date(Date.now() + 60_000),
        sourceType: "task", sourceId: task.id
      });
      assert.equal((await usage.listMetric("tool_calls", new Date(Date.now() - 2000), new Date(Date.now() + 120_000))).length, 1);

      const quota = new QuotaRepository(tx, tenantA);
      await quota.upsert({ metric: "tool_calls", period: "day", limitValue: 100, hardLimit: true, enabled: true });
      assert.equal((await quota.get("tool_calls", "day")).length, 1);
      return { taskId: task.id, fileId: file.id };
    });
    const hiddenOperations = await withTenantContext(connection.db, tenantB, async (tx) => ({
      tasks: await tx.execute(sql`select id from tasks where id = ${operations.taskId}`),
      files: await tx.execute(sql`select id from stored_files where id = ${operations.fileId}`)
    }));
    assert.equal(hiddenOperations.tasks.length, 0);
    assert.equal(hiddenOperations.files.length, 0);

    // 普通应用角色不能执行全租户孤儿巡检；避免 RLS 隐藏数据造成假阴性。
    await assert.rejects(inspectIdentityTenantIntegrity(connection.db));
    await assert.rejects(inspectSaasIntegrity(connection.db));
    await connection.client.unsafe("reset role");
  } finally {
    if (concurrentConnection) await concurrentConnection.close();
    try { await connection.client.unsafe("reset role"); } catch { /* 连接关闭前尽力恢复角色 */ }
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.client.unsafe(`drop role if exists "${roleName}"`);
    await connection.close();
  }
});
