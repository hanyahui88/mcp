import { and, desc, eq, or } from "drizzle-orm";
import type { TenantTransaction } from "../tenant-context.js";
import { skills, skillVersions } from "../schema/saas.js";
import { assertTenantExists, assertUserExists, LogicalReferenceNotFoundError } from "../integrity.js";

export type SkillOwnerScope = "platform" | "tenant";
export type SkillLifecycleStatus = "draft" | "published" | "disabled" | "deprecated";

/** Skill 版本内容；摘要由服务层计算，仓储不做敏感内容判断。 */
export interface SkillVersionInput {
  content: string;
  contentDigest: string;
}

/** Skill 仓储；调用方必须使用可信租户或平台管理员事务。 */
export class SkillRepository {
  constructor(private readonly transaction: TenantTransaction, private readonly tenantId: string) {}

  /** 当前租户可发现集合：已发布平台 Skill + 本租户 Skill。 */
  listVisible() {
    return this.transaction.select({
      id: skills.id,
      ownerScope: skills.ownerScope,
      tenantId: skills.tenantId,
      name: skills.name,
      description: skills.description,
      status: skills.status,
      currentVersion: skills.currentVersion
    }).from(skills)
      .where(or(
        and(eq(skills.ownerScope, "platform"), eq(skills.status, "published")),
        and(eq(skills.ownerScope, "tenant"), eq(skills.tenantId, this.tenantId))
      ))
      .orderBy(skills.ownerScope, skills.name);
  }

  listTenantSkills() {
    return this.transaction.select().from(skills)
      .where(and(eq(skills.ownerScope, "tenant"), eq(skills.tenantId, this.tenantId)))
      .orderBy(skills.createdAt);
  }

  listPlatformSkills() {
    return this.transaction.select().from(skills)
      .where(eq(skills.ownerScope, "platform"))
      .orderBy(skills.createdAt);
  }

  getTenantSkill(id: string) {
    return this.transaction.select().from(skills)
      .where(and(eq(skills.id, id), eq(skills.ownerScope, "tenant"), eq(skills.tenantId, this.tenantId)))
      .limit(1);
  }

  getPlatformSkill(id: string) {
    return this.transaction.select().from(skills)
      .where(and(eq(skills.id, id), eq(skills.ownerScope, "platform")))
      .limit(1);
  }

  async createTenantSkill(input: {
    id: string; name: string; description: string; createdBy: string;
  }) {
    await assertTenantExists(this.transaction, this.tenantId);
    await assertUserExists(this.transaction, input.createdBy);
    const [skill] = await this.transaction.insert(skills).values({
      id: input.id, ownerScope: "tenant", tenantId: this.tenantId,
      name: input.name, description: input.description, status: "draft", createdBy: input.createdBy
    }).returning();
    return skill;
  }

  async createPlatformSkill(input: { id: string; name: string; description: string; createdBy: string }) {
    await assertUserExists(this.transaction, input.createdBy);
    const [skill] = await this.transaction.insert(skills).values({
      id: input.id, ownerScope: "platform", tenantId: null,
      name: input.name, description: input.description, status: "draft", createdBy: input.createdBy
    }).returning();
    return skill;
  }

  /** 只有 Draft 可修改元数据；已发布内容只能通过追加版本修订。 */
  async updateDraft(id: string, ownerScope: SkillOwnerScope, input: { name: string; description: string }) {
    await this.lockSkill(id, ownerScope);
    const conditions = ownerScope === "tenant"
      ? and(eq(skills.id, id), eq(skills.ownerScope, "tenant"), eq(skills.tenantId, this.tenantId), eq(skills.status, "draft"))
      : and(eq(skills.id, id), eq(skills.ownerScope, "platform"), eq(skills.status, "draft"));
    const [updated] = await this.transaction.update(skills).set({
      name: input.name, description: input.description, updatedAt: new Date()
    }).where(conditions).returning();
    return updated ?? null;
  }

  /** 追加不可变版本；已发布和禁用 Skill 均可继续追加，deprecated 除外。 */
  async createVersion(skillId: string, ownerScope: SkillOwnerScope, input: SkillVersionInput) {
    await this.lockSkill(skillId, ownerScope);
    const [skill] = ownerScope === "tenant" ? await this.getTenantSkill(skillId) : await this.getPlatformSkill(skillId);
    if (!skill) throw new LogicalReferenceNotFoundError("skill_versions.skill_id");
    if (skill.status === "deprecated") throw new Error("SKILL_DEPRECATED");
    const [latest] = await this.transaction.select({ version: skillVersions.version }).from(skillVersions)
      .where(eq(skillVersions.skillId, skillId)).orderBy(desc(skillVersions.version)).limit(1);
    const [created] = await this.transaction.insert(skillVersions).values({
      skillId, version: (latest?.version ?? 0) + 1,
      content: input.content, contentDigest: input.contentDigest
    }).returning();
    if (!created) throw new Error("SKILL_VERSION_CREATE_FAILED");
    return created;
  }

  /** 发布指定版本；回滚同样复用此方法，不覆盖历史版本。 */
  async publish(skillId: string, version: number, ownerScope: SkillOwnerScope) {
    await this.lockSkill(skillId, ownerScope);
    const [skill] = ownerScope === "tenant" ? await this.getTenantSkill(skillId) : await this.getPlatformSkill(skillId);
    if (!skill) throw new LogicalReferenceNotFoundError("skills.id");
    if (skill.status === "deprecated") throw new Error("SKILL_DEPRECATED");
    const [versionRow] = await this.transaction.select({ id: skillVersions.id }).from(skillVersions)
      .where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.version, version))).limit(1);
    if (!versionRow) throw new LogicalReferenceNotFoundError("skill_versions.version");
    const updateConditions = ownerScope === "tenant"
      ? and(eq(skills.id, skillId), eq(skills.ownerScope, "tenant"), eq(skills.tenantId, this.tenantId))
      : and(eq(skills.id, skillId), eq(skills.ownerScope, "platform"));
    const [updated] = await this.transaction.update(skills).set({
      status: "published", currentVersion: version, updatedAt: new Date()
    }).where(updateConditions).returning();
    return updated;
  }

  async changeStatus(skillId: string, ownerScope: SkillOwnerScope, status: "disabled" | "deprecated") {
    await this.lockSkill(skillId, ownerScope);
    const [skill] = ownerScope === "tenant" ? await this.getTenantSkill(skillId) : await this.getPlatformSkill(skillId);
    if (!skill) throw new LogicalReferenceNotFoundError("skills.id");
    if (skill.status === "deprecated" && status !== "deprecated") throw new Error("SKILL_DEPRECATED");
    const updateConditions = ownerScope === "tenant"
      ? and(eq(skills.id, skillId), eq(skills.ownerScope, "tenant"), eq(skills.tenantId, this.tenantId))
      : and(eq(skills.id, skillId), eq(skills.ownerScope, "platform"));
    const [updated] = await this.transaction.update(skills).set({
      status, updatedAt: new Date()
    }).where(updateConditions).returning();
    return updated;
  }

  async listVersions(skillId: string, ownerScope: SkillOwnerScope) {
    const [skill] = ownerScope === "tenant" ? await this.getTenantSkill(skillId) : await this.getPlatformSkill(skillId);
    if (!skill) throw new LogicalReferenceNotFoundError("skills.id");
    return this.transaction.select().from(skillVersions).where(eq(skillVersions.skillId, skillId))
      .orderBy(desc(skillVersions.version));
  }

  /** 按名称读取当前可发现的已发布 Skill 及其版本内容。 */
  async findPublishedByName(name: string, ownerScope?: SkillOwnerScope) {
    const conditions = [eq(skills.name, name), eq(skills.status, "published")];
    if (ownerScope === "platform") conditions.push(eq(skills.ownerScope, "platform"));
    if (ownerScope === "tenant") {
      conditions.push(eq(skills.ownerScope, "tenant"), eq(skills.tenantId, this.tenantId));
    } else if (ownerScope === undefined) {
      conditions.push(or(
        eq(skills.ownerScope, "platform"),
        and(eq(skills.ownerScope, "tenant"), eq(skills.tenantId, this.tenantId))
      )!);
    }
    const [skill] = await this.transaction.select().from(skills)
      .where(and(...conditions))
      .orderBy(skills.ownerScope)
      .limit(1);
    if (!skill || skill.currentVersion === null) return null;
    const [version] = await this.transaction.select().from(skillVersions)
      .where(and(eq(skillVersions.skillId, skill.id), eq(skillVersions.version, skill.currentVersion)))
      .limit(1);
    return version ? { skill, version } : null;
  }

  private async lockSkill(id: string, ownerScope: SkillOwnerScope) {
    const conditions = ownerScope === "tenant"
      ? and(eq(skills.id, id), eq(skills.ownerScope, "tenant"), eq(skills.tenantId, this.tenantId))
      : and(eq(skills.id, id), eq(skills.ownerScope, "platform"));
    const [row] = await this.transaction.select({ id: skills.id }).from(skills)
      .where(conditions).for("update").limit(1);
    if (!row) throw new LogicalReferenceNotFoundError("skills.id");
  }
}