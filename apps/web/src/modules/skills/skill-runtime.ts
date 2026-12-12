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
  readonly contentDigest: string;
  readonly contentSize: number;
}

/**
 * SaaS Skill 运行时目录。
 *
 * 每次读取前重新校验租户成员关系；只返回已发布版本，并按 current_version
 * 绑定正文，保证发布/回滚切换对运行时立即生效。现有 MCP Server 的
 * SaaS MCP Server 通过签名内部 API 使用本目录；独立本地模式仍保留 filesystem Skills。
 */
export class SkillRuntimeCatalog {
  private readonly tenants: TenantRepository;

  constructor(private readonly database: Database, tenants: TenantRepository = new TenantRepository(database)) {
    this.tenants = tenants;
  }

  async listPublished(context: TenantContext): Promise<RuntimeSkillSummary[]> {
    assertTenantContextActive(context);
    await this.assertMembership(context);
    return withTenantContext(this.database, context.tenantId, async (tx) => {
      const repository = new SkillRepository(tx, context.tenantId);
      const visible = filterRuntimeSkills(await repository.listVisible(), context.tenantId);
      // 平台 Skill 优先；同名租户 Skill 不重复暴露，避免 list/get 返回不同正文。
      const unique = visible.filter((row, index) =>
        visible.findIndex((candidate) => candidate.name === row.name) === index);
      const result: RuntimeSkillSummary[] = [];
      for (const row of unique) {
        const ownerScope = row.ownerScope === "platform" ? "platform" : "tenant";
        const found = await repository.findPublishedByName(row.name, ownerScope);
        if (!found) continue;
        const contentSize = Buffer.byteLength(found.version.content, "utf8");
        if (skillContentDigest(found.version.content) !== found.version.contentDigest) {
          throw new SkillModuleError("SKILL_CONTENT_DIGEST_MISMATCH", 500, "Skill 版本内容摘要校验失败");
        }
        result.push({
          skillId: row.id, name: row.name, description: row.description,
          version: found.version.version, ownerScope,
          contentDigest: found.version.contentDigest, contentSize
        });
      }
      return result;
    });
  }

  /** 按名称读取当前发布版本的完整正文；平台 Skill 优先于同名租户 Skill。 */
  async loadPublished(context: TenantContext, name: string): Promise<RuntimeSkill | null> {
    assertTenantContextActive(context);
    await this.assertMembership(context);
    const found = await withTenantContext(this.database, context.tenantId, (tx) =>
      new SkillRepository(tx, context.tenantId).findPublishedByName(name));
    if (!found) return null;
    const skill: RuntimeSkill = {
      skillId: found.skill.id,
      name: found.skill.name,
      description: found.skill.description,
      version: found.version.version,
      content: found.version.content,
      contentDigest: found.version.contentDigest,
      contentSize: Buffer.byteLength(found.version.content, "utf8"),
      ownerScope: found.skill.ownerScope
    };
    if (!SkillRuntimeCatalog.verifyDigest(skill)) {
      throw new SkillModuleError("SKILL_CONTENT_DIGEST_MISMATCH", 500, "Skill 版本内容摘要校验失败");
    }
    return skill;
  }

  /** 内容摘要用于检测数据库内容被篡改或迁移错误。 */
  static verifyDigest(skill: RuntimeSkill): boolean {
    return skillContentDigest(skill.content) === skill.contentDigest &&
      Buffer.byteLength(skill.content, "utf8") === skill.contentSize;
  }

  private async assertMembership(context: TenantContext): Promise<void> {
    const membership = await this.tenants.resolveMembership(context.userId, context.tenantId);
    if (!membership) {
      throw new SkillModuleError("TENANT_MEMBERSHIP_REQUIRED", 403, "当前用户不是该租户的有效成员");
    }
  }
}