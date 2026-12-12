import { assertTenantContextActive, type TenantContext } from "@mcp/core";
import {
  SkillRepository,
  TenantRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import {
  SkillModuleError,
  filterRuntimeSkills,
  skillContentDigest,
  type RuntimeSkill
} from "./skill-contracts";

/** 运行时列表视图；列表阶段不加载正文，避免一次性注入全部 Skill。 */
export interface RuntimeSkillSummary {
  readonly skillId: string;
  readonly name: string;
  readonly description: string;
  readonly version: number;
  readonly ownerScope: string;
}

/**
 * SaaS Skill 运行时目录。
 *
 * 每次读取前重新校验租户成员关系；只返回已发布版本，并按 current_version
 * 绑定正文，保证发布/回滚切换对运行时立即生效。现有 MCP Server 的
 * filesystem Skills 加载保持原路径，不受本目录影响。
 */
export class SkillRuntimeCatalog {
  private readonly tenants: TenantRepository;

  constructor(private readonly database: Database, tenants: TenantRepository = new TenantRepository(database)) {
    this.tenants = tenants;
  }

  async listPublished(context: TenantContext): Promise<RuntimeSkillSummary[]> {
    assertTenantContextActive(context);
    await this.assertMembership(context);
    const rows = await withTenantContext(this.database, context.tenantId, (tx) =>
      new SkillRepository(tx, context.tenantId).listVisible());
    return filterRuntimeSkills(rows, context.tenantId).map((row) => ({
      skillId: row.id,
      name: row.name,
      description: row.description,
      version: row.currentVersion ?? 0,
      ownerScope: row.ownerScope
    }));
  }

  /** 按名称读取当前发布版本的完整正文；平台 Skill 优先于同名租户 Skill。 */
  async loadPublished(context: TenantContext, name: string): Promise<RuntimeSkill | null> {
    assertTenantContextActive(context);
    await this.assertMembership(context);
    const found = await withTenantContext(this.database, context.tenantId, (tx) =>
      new SkillRepository(tx, context.tenantId).findPublishedByName(name));
    if (!found) return null;
    return {
      skillId: found.skill.id,
      name: found.skill.name,
      description: found.skill.description,
      version: found.version.version,
      content: found.version.content,
      contentDigest: found.version.contentDigest,
      ownerScope: found.skill.ownerScope
    };
  }

  /** 内容摘要用于检测数据库内容被篡改或迁移错误。 */
  static verifyDigest(skill: RuntimeSkill): boolean {
    return skillContentDigest(skill.content) === skill.contentDigest;
  }

  private async assertMembership(context: TenantContext): Promise<void> {
    const membership = await this.tenants.resolveMembership(context.userId, context.tenantId);
    if (!membership) {
      throw new SkillModuleError("TENANT_MEMBERSHIP_REQUIRED", 403, "当前用户不是该租户的有效成员");
    }
  }
}