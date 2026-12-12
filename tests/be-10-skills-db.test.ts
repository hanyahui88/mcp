import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  createDatabase,
  runMigrations,
  sql,
  withPlatformAdminContext,
  withTenantContext,
  SkillRepository,
  TenantRepository,
  type Database
} from "../packages/database/src/index.js";
import type { TenantContext } from "../packages/core/src/tenant-context.js";
import { skillContentDigest } from "../apps/web/src/modules/skills/skill-contracts.js";
import { SkillRuntimeCatalog } from "../apps/web/src/modules/skills/skill-runtime.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

const contextFor = (tenantId: string, userId: string): TenantContext => ({
  tenantId,
  userId,
  issuer: "https://issuer.example.test",
  platformSubject: "subject",
  scopes: [],
  requestId: "be10-request",
  expiresAt: Date.now() + 60_000
});

/** BE-10 数据库集成：租户/平台 Skill 版本、发布切换和运行时可见性。 */
test("BE-10 publishes Skill versions and exposes only published runtime content", {
  skip: !databaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `be10_skills_${process.pid}`;
  const userA = randomUUID();
  const userB = randomUUID();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const skillId = randomUUID();
  const platformSkillId = randomUUID();

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await seedTenants(connection.db, { userA, userB, tenantA, tenantB });

    const version = await withTenantContext(connection.db, tenantA, async (tx) => {
      const skills = new SkillRepository(tx, tenantA);
      await skills.createTenantSkill({
        id: skillId, name: "order-help", description: "Order help", createdBy: userA
      });
      return skills.createVersion(skillId, "tenant", {
        content: "# Order help v1", contentDigest: skillContentDigest("# Order help v1")
      });
    });
    await withTenantContext(connection.db, tenantA, async (tx) => {
      const skills = new SkillRepository(tx, tenantA);
      await skills.publish(skillId, version.version, "tenant");
      const updated = await skills.updateDraft(skillId, "tenant", { name: "x", description: "x" });
      // 已发布 Skill 不再接受 Draft 元数据直接修改。
      assert.equal(updated, null);
    });

    const catalog = new SkillRuntimeCatalog(connection.db, new TenantRepository(connection.db));
    const loaded = await catalog.loadPublished(contextFor(tenantA, userA), "order-help");
    assert.equal(loaded?.version, 1);
    assert.equal(loaded?.content, "# Order help v1");
    assert.equal(loaded?.contentDigest, skillContentDigest("# Order help v1"));
    assert.equal(loaded?.contentSize, Buffer.byteLength("# Order help v1", "utf8"));
    const listedA = await catalog.listPublished(contextFor(tenantA, userA));
    assert.equal(listedA.length, 1);
    assert.equal(listedA[0]?.contentDigest, skillContentDigest("# Order help v1"));
    assert.equal(listedA[0]?.contentSize, Buffer.byteLength("# Order help v1", "utf8"));
    assert.equal((await catalog.listPublished(contextFor(tenantB, userB))).length, 0);

    // 平台 Skill 发布后对两个租户可见，但 Draft 不可见。
    await connection.db.execute(sql`insert into platform_admins (user_id, granted_by) values (${userA}, ${userA})`);
    const platformVersion = await withPlatformAdminContext(connection.db, userA, async (tx) => {
      const skills = new SkillRepository(tx, "");
      await skills.createPlatformSkill({
        id: platformSkillId, name: "platform-help", description: "Platform help", createdBy: userA
      });
      return skills.createVersion(platformSkillId, "platform", {
        content: "# Platform", contentDigest: skillContentDigest("# Platform")
      });
    });
    assert.equal((await catalog.loadPublished(contextFor(tenantB, userB), "platform-help")), null);
    await withPlatformAdminContext(connection.db, userA, async (tx) => {
      await new SkillRepository(tx, "").publish(platformSkillId, platformVersion.version, "platform");
    });
    assert.equal((await catalog.loadPublished(contextFor(tenantB, userB), "platform-help"))?.content, "# Platform");
    assert.equal((await catalog.listPublished(contextFor(tenantB, userB))).length, 1);
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});

/** 写入最小租户夹具；成员关系由运行时目录重新校验。 */
async function seedTenants(database: Database, ids: {
  userA: string; userB: string; tenantA: string; tenantB: string;
}): Promise<void> {
  await database.execute(sql`insert into users (id, display_name) values
    (${ids.userA}, 'BE-10 A'), (${ids.userB}, 'BE-10 B')`);
  await database.execute(sql`insert into tenants (id, name, slug, created_by) values
    (${ids.tenantA}, 'BE-10 A', ${`be10-a-${process.pid}`}, ${ids.userA}),
    (${ids.tenantB}, 'BE-10 B', ${`be10-b-${process.pid}`}, ${ids.userB})`);
  await database.execute(sql`insert into tenant_members (tenant_id, user_id, role, status, joined_at) values
    (${ids.tenantA}, ${ids.userA}, 'owner', 'active', now()),
    (${ids.tenantB}, ${ids.userB}, 'owner', 'active', now())`);
}