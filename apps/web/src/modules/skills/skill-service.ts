import { randomUUID } from "node:crypto";
import {
  AuditLogRepository,
  PlatformAuditLogRepository,
  SkillRepository,
  withPlatformAdminContext,
  withTenantContext,
  type Database,
  type PlatformAdminRepository,
  type SkillOwnerScope,
  type TenantRepository
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import { tenantActionAllowed } from "../authorization/policy";
import { TenantAccessError, TenantService } from "../tenant/tenant-service";
import { PlatformAdminAuthorizer, ToolRegistryAuthorizationError } from "../tools/registry/tool-registry-authorizer";
import {
  SkillModuleError,
  skillContentDigest,
  validateSkillInput,
  type SkillInput
} from "./skill-contracts";

export class SkillServiceError extends TenantAccessError {
  constructor(code: string, status: number) {
    super(code, status);
    this.name = "SkillServiceError";
  }
}

function fail(code: string, status: number): never {
  throw new SkillServiceError(code, status);
}

function mapSkillError(error: unknown): never {
  if (error instanceof SkillServiceError) throw error;
  if (error instanceof TenantAccessError) throw new SkillServiceError(error.code, error.status);
  if (error instanceof ToolRegistryAuthorizationError) throw new SkillServiceError(error.code, error.status);
  if (error instanceof SkillModuleError) throw new SkillServiceError(error.code, error.status);
  if (error && typeof error === "object" && "code" in error && error.code === "23505") {
    fail("SKILL_NAME_CONFLICT", 409);
  }
  if (error instanceof Error) {
    if (error.message === "SKILL_DEPRECATED") fail("SKILL_DEPRECATED", 409);
    if (error.message === "SKILL_VERSION_CREATE_FAILED") fail("SKILL_OPERATION_FAILED", 500);
    if (error.message.startsWith("Logical reference does not exist")) fail("SKILL_NOT_FOUND", 404);
  }
  fail("SKILL_OPERATION_FAILED", 500);
}

/** 审计事件只记录名称、版本和摘要，不写 Skill 正文。 */
function auditMetadata(scope: SkillOwnerScope, name: string, version: number, digest: string) {
  return { ownerScope: scope, name, version, contentDigest: digest };
}

/**
 * Skill 管理应用服务。
 *
 * 平台 Skill 仅 Platform Admin 可管理；租户 Skill 仅 Owner/Admin 可写。
 * Skill 发布不代表模型自动执行，运行时仍由 SkillRuntimeCatalog 按版本读取。
 */
export class SkillService {
  private readonly tenantService: TenantService;
  private readonly platformAdmins: PlatformAdminAuthorizer;

  constructor(
    private readonly database: Database,
    tenants: TenantRepository,
    platformAdminRepository: PlatformAdminRepository
  ) {
    this.tenantService = new TenantService(tenants);
    this.platformAdmins = new PlatformAdminAuthorizer(platformAdminRepository);
  }

  private async authorizeTenantManager(session: PlatformSession, tenantId: string, requestId: string) {
    const result = await this.tenantService.authorize(session, tenantId, requestId);
    if (!tenantActionAllowed(result.actor.role, "skill.manage")) fail("AUTHORIZATION_DENIED", 403);
    return result.actor;
  }

  private tenantRepository<T>(tenantId: string, callback: (
    skills: SkillRepository, audit: AuditLogRepository
  ) => Promise<T>) {
    return withTenantContext(this.database, tenantId, (tx) => callback(
      new SkillRepository(tx, tenantId), new AuditLogRepository(tx, tenantId)
    ));
  }

  /** 平台操作在独立平台审计表中记录，不伪装为租户审计。 */
  private async platformRepository<T>(session: PlatformSession, callback: (
    skills: SkillRepository, audit: PlatformAuditLogRepository, actorUserId: string
  ) => Promise<T>) {
    const actor = await this.platformAdmins.authorize(session);
    return withPlatformAdminContext(this.database, actor.userId, (tx) =>
      callback(new SkillRepository(tx, ""), new PlatformAuditLogRepository(tx), actor.userId));
  }

  /** 租户成员可查看当前可发现 Skill，包括本租户 Draft。 */
  async listVisible(session: PlatformSession, tenantId: string, requestId: string) {
    try {
      await this.tenantService.authorize(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, (skills) => skills.listVisible());
    } catch (error) { mapSkillError(error); }
  }

  async listTenantSkills(session: PlatformSession, tenantId: string, requestId: string) {
    try {
      await this.tenantService.authorize(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, (skills) => skills.listTenantSkills());
    } catch (error) { mapSkillError(error); }
  }

  async getTenantSkill(session: PlatformSession, tenantId: string, skillId: string, requestId: string) {
    try {
      await this.tenantService.authorize(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, async (skills) => {
        const [skill] = await skills.getTenantSkill(skillId);
        if (!skill) fail("SKILL_NOT_FOUND", 404);
        return { skill, versions: await skills.listVersions(skillId, "tenant") };
      });
    } catch (error) { mapSkillError(error); }
  }

  /** 创建租户 Draft，并在同一事务内写入首个不可变版本。 */
  async createTenantDraft(session: PlatformSession, tenantId: string, input: unknown, requestId: string) {
    try {
      const actor = await this.authorizeTenantManager(session, tenantId, requestId);
      const skill = validateSkillInput(input);
      return await this.tenantRepository(tenantId, (skills, audit) => this.createRecord(
        skills, audit, "tenant", skill, actor.userId, requestId
      ));
    } catch (error) { mapSkillError(error); }
  }

  /** 修改 Draft 元数据并追加新版本；已发布 Skill 需通过新版本发布。 */
  async updateTenantDraft(
    session: PlatformSession, tenantId: string, skillId: string, input: unknown, requestId: string
  ) {
    try {
      const actor = await this.authorizeTenantManager(session, tenantId, requestId);
      const skill = validateSkillInput(input);
      return await this.tenantRepository(tenantId, async (skills, audit) => {
        const updated = await skills.updateDraft(skillId, "tenant", {
          name: skill.name, description: skill.description
        });
        if (!updated) fail("SKILL_DRAFT_REQUIRED", 409);
        return this.appendVersion(skills, audit, "tenant", skillId, skill, actor.userId, requestId);
      });
    } catch (error) { mapSkillError(error); }
  }

  async publishTenant(
    session: PlatformSession, tenantId: string, skillId: string, version: number, requestId: string
  ) {
    try {
      const actor = await this.authorizeTenantManager(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, async (skills, audit) => {
        const published = await skills.publish(skillId, version, "tenant");
        if (!published) fail("SKILL_OPERATION_FAILED", 500);
        await this.appendAudit(audit, actor.userId, requestId, "skill.published", skillId,
          auditMetadata("tenant", published.name, version, ""));
        return published;
      });
    } catch (error) { mapSkillError(error); }
  }

  async disableTenant(session: PlatformSession, tenantId: string, skillId: string, requestId: string) {
    try {
      const actor = await this.authorizeTenantManager(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, async (skills, audit) => {
        const updated = await skills.changeStatus(skillId, "tenant", "disabled");
        if (!updated) fail("SKILL_OPERATION_FAILED", 500);
        await this.appendAudit(audit, actor.userId, requestId, "skill.disabled", skillId,
          { ownerScope: "tenant", name: updated.name, currentVersion: updated.currentVersion });
        return updated;
      });
    } catch (error) { mapSkillError(error); }
  }

  async deprecateTenant(session: PlatformSession, tenantId: string, skillId: string, requestId: string) {
    try {
      const actor = await this.authorizeTenantManager(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, async (skills, audit) => {
        const updated = await skills.changeStatus(skillId, "tenant", "deprecated");
        if (!updated) fail("SKILL_OPERATION_FAILED", 500);
        await this.appendAudit(audit, actor.userId, requestId, "skill.deprecated", skillId,
          { ownerScope: "tenant", name: updated.name, currentVersion: updated.currentVersion });
        return updated;
      });
    } catch (error) { mapSkillError(error); }
  }

  /** 回滚复用发布语义：把旧版本重新设为 current_version。 */
  async rollbackTenant(
    session: PlatformSession, tenantId: string, skillId: string, version: number, requestId: string
  ) {
    return this.publishTenant(session, tenantId, skillId, version, requestId);
  }

  async listPlatformSkills(session: PlatformSession) {
    try {
      return await this.platformRepository(session, (skills) => skills.listPlatformSkills());
    } catch (error) { mapSkillError(error); }
  }

  async getPlatformSkill(session: PlatformSession, skillId: string) {
    try {
      return await this.platformRepository(session, async (skills) => {
        const [skill] = await skills.getPlatformSkill(skillId);
        if (!skill) fail("SKILL_NOT_FOUND", 404);
        return { skill, versions: await skills.listVersions(skillId, "platform") };
      });
    } catch (error) { mapSkillError(error); }
  }

  async createPlatformDraft(session: PlatformSession, input: unknown, requestId: string) {
    try {
      const skill = validateSkillInput(input);
      return await this.platformRepository(session, (skills, audit, actorUserId) =>
        this.createPlatformRecord(skills, audit, skill, actorUserId, requestId));
    } catch (error) { mapSkillError(error); }
  }

  async updatePlatformDraft(session: PlatformSession, skillId: string, input: unknown, requestId: string) {
    try {
      const skill = validateSkillInput(input);
      return await this.platformRepository(session, async (skills, audit, actorUserId) => {
        const updated = await skills.updateDraft(skillId, "platform", {
          name: skill.name, description: skill.description
        });
        if (!updated) fail("SKILL_DRAFT_REQUIRED", 409);
        return this.appendPlatformVersion(skills, audit, skillId, skill, actorUserId, requestId);
      });
    } catch (error) { mapSkillError(error); }
  }

  async publishPlatform(session: PlatformSession, skillId: string, version: number, requestId: string) {
    try {
      return await this.platformRepository(session, async (skills, audit, actorUserId) => {
        const published = await skills.publish(skillId, version, "platform");
        if (!published) fail("SKILL_OPERATION_FAILED", 500);
        const versionRecord = (await skills.listVersions(skillId, "platform"))
          .find((item) => item.version === version);
        if (!versionRecord) fail("SKILL_OPERATION_FAILED", 500);
        await this.appendPlatformAudit(audit, actorUserId, requestId, "skill.published", skillId,
          auditMetadata("platform", published.name, version, versionRecord.contentDigest));
        return published;
      });
    } catch (error) { mapSkillError(error); }
  }

  async disablePlatform(session: PlatformSession, skillId: string, requestId: string) {
    try {
      return await this.platformRepository(session, async (skills, audit, actorUserId) => {
        const updated = await skills.changeStatus(skillId, "platform", "disabled");
        if (!updated) fail("SKILL_OPERATION_FAILED", 500);
        await this.appendPlatformAudit(audit, actorUserId, requestId, "skill.disabled", skillId,
          { ownerScope: "platform", name: updated.name, currentVersion: updated.currentVersion });
        return updated;
      });
    } catch (error) { mapSkillError(error); }
  }

  /** 平台 Skill 创建与首个版本；记录创建和版本摘要审计。 */
  private async createPlatformRecord(
    skills: SkillRepository,
    audit: PlatformAuditLogRepository,
    skill: SkillInput,
    actorUserId: string,
    requestId: string
  ) {
    const id = randomUUID();
    const created = await skills.createPlatformSkill({
      id, name: skill.name, description: skill.description, createdBy: actorUserId
    });
    if (!created) fail("SKILL_OPERATION_FAILED", 500);
    await this.appendPlatformAudit(audit, actorUserId, requestId, "skill.created", id,
      { ownerScope: "platform", name: skill.name });
    return {
      skill: created,
      version: await this.appendPlatformVersion(skills, audit, id, skill, actorUserId, requestId)
    };
  }

  private async appendPlatformVersion(
    skills: SkillRepository,
    audit: PlatformAuditLogRepository,
    skillId: string,
    skill: SkillInput,
    actorUserId: string,
    requestId: string
  ) {
    const digest = skillContentDigest(skill.content);
    const version = await skills.createVersion(skillId, "platform", {
      content: skill.content, contentDigest: digest
    });
    await this.appendPlatformAudit(audit, actorUserId, requestId, "skill.version_created", skillId,
      auditMetadata("platform", skill.name, version.version, digest));
    return version;
  }

  private appendPlatformAudit(
    audit: PlatformAuditLogRepository,
    actorUserId: string,
    requestId: string,
    action: string,
    skillId: string,
    metadata: Record<string, unknown>
  ) {
    return audit.append({
      actorUserId, action, resourceType: "skill", resourceId: skillId,
      outcome: "success", requestId, metadata
    });
  }

  private async createRecord(
    skills: SkillRepository,
    audit: AuditLogRepository,
    scope: "tenant",
    skill: SkillInput,
    actorUserId: string,
    requestId: string
  ) {
    const id = randomUUID();
    const created = await skills.createTenantSkill({
      id, name: skill.name, description: skill.description, createdBy: actorUserId
    });
    if (!created) fail("SKILL_OPERATION_FAILED", 500);
    await this.appendAudit(audit, actorUserId, requestId, "skill.created", id,
      { ownerScope: scope, name: skill.name });
    return {
      skill: created,
      version: await this.appendVersion(skills, audit, scope, id, skill, actorUserId, requestId)
    };
  }

  private async appendVersion(
    skills: SkillRepository,
    audit: AuditLogRepository,
    scope: SkillOwnerScope,
    skillId: string,
    skill: SkillInput,
    actorUserId: string,
    requestId: string
  ) {
    const digest = skillContentDigest(skill.content);
    const version = await skills.createVersion(skillId, scope, { content: skill.content, contentDigest: digest });
    await this.appendAudit(audit, actorUserId, requestId, "skill.version_created", skillId,
      auditMetadata(scope, skill.name, version.version, digest));
    return version;
  }

  private appendAudit(
    audit: AuditLogRepository,
    actorUserId: string,
    requestId: string,
    action: string,
    skillId: string,
    metadata: Record<string, unknown>
  ) {
    return audit.append({
      actorType: "user", actorUserId, action, resourceType: "skill", resourceId: skillId,
      outcome: "success", requestId, metadata
    });
  }
}