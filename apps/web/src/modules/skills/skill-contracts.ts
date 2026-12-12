import { createHash } from "node:crypto";

/** Skill 管理错误；错误信息不得包含 Skill 正文或检测到的秘密值。 */
export class SkillModuleError extends Error {
  constructor(readonly code: string, readonly status: number, message: string = code) {
    super(message);
    this.name = "SkillModuleError";
  }
}

export interface SkillInput {
  readonly name: string;
  readonly description: string;
  readonly content: string;
}

/** 运行时 Skill 视图；只包含模型可读内容，不含租户内部标识之外的数据。 */
export interface RuntimeSkill {
  readonly skillId: string;
  readonly name: string;
  readonly description: string;
  readonly version: number;
  readonly content: string;
  readonly contentDigest: string;
  readonly contentSize: number;
  readonly ownerScope: string;
}

export interface SkillFrontmatter {
  readonly name: string;
  readonly description: string;
}

const SKILL_NAME = /^[a-z][a-z0-9-]{0,159}$/;
const MAX_CONTENT_BYTES = 256 * 1024;
const MAX_DESCRIPTION = 2000;

/**
 * 常见的凭证形态扫描。
 *
 * 只匹配“赋值形式 + 足够长的字面量”或已知密钥前缀，避免把普通文档中的
 * “token/secret”说明误判为泄漏；错误只报告行号，不回显匹配内容。
 */
const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:authorization|api[_-]?key|secret|token|password)\s*[:=]\s*["']?(?:bearer\s+|basic\s+)?[A-Za-z0-9_./+=-]{16,}/i,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(code: string, message: string): never {
  throw new SkillModuleError(code, 400, message);
}

/** 校验 Skill 名称：小写字母开头，只允许小写字母、数字和连字符。 */
export function validateSkillName(value: unknown): string {
  if (typeof value !== "string" || !SKILL_NAME.test(value)) {
    fail("SKILL_NAME_INVALID", "Skill 名称必须为小写字母开头的 kebab-case");
  }
  return value;
}

/** 校验并扫描 SKILL.md 正文；发现疑似凭证时 fail-closed。 */
export function validateSkillContent(value: unknown): string {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") === 0) {
    fail("SKILL_CONTENT_INVALID", "Skill 内容不能为空");
  }
  if (Buffer.byteLength(value, "utf8") > MAX_CONTENT_BYTES) {
    fail("SKILL_CONTENT_TOO_LARGE", "Skill 内容超过允许的大小");
  }
  const lines = value.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    if (SECRET_PATTERNS.some((pattern) => pattern.test(lines[index] ?? ""))) {
      throw new SkillModuleError("SKILL_SENSITIVE_CONTENT", 400,
        `Skill 内容疑似包含凭证（第 ${index + 1} 行），请移除后再保存`);
    }
  }
  return value;
}

/** 校验创建/编辑输入；未知字段直接拒绝。 */
export function validateSkillInput(value: unknown): SkillInput {
  if (!isRecord(value)) fail("VALIDATION_FAILED", "Skill 输入必须是对象");
  const allowed = new Set(["name", "description", "content"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) fail("VALIDATION_FAILED", "Skill 输入包含不支持的字段");
  if (typeof value.description !== "string" || value.description.length > MAX_DESCRIPTION) {
    fail("SKILL_DESCRIPTION_INVALID", "Skill 描述不合法");
  }
  return {
    name: validateSkillName(value.name),
    description: value.description.trim(),
    content: validateSkillContent(value.content)
  };
}

/** 计算不可变版本摘要；用于变更记录与完整性校验。 */
export function skillContentDigest(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** 读取 SKILL.md frontmatter；缺失或格式错误时返回空值而不是抛出。 */
export function parseSkillFrontmatter(content: string): SkillFrontmatter | null {
  if (!content.startsWith("---")) return null;
  const end = content.indexOf("\n---", 3);
  if (end < 0) return null;
  const block = content.slice(3, end).trim();
  const name = /^name:\s*(.+)$/m.exec(block)?.[1]?.trim();
  const description = /^description:\s*(.+)$/m.exec(block)?.[1]?.trim();
  if (!name || !description) return null;
  return { name: name.replace(/^["']|["']$/g, ""), description: description.replace(/^["']|["']$/g, "") };
}

/**
 * 运行时只暴露已发布 Skill，并优先平台 Skill；草稿、禁用和跨租户记录不可见。
 * SQL/RLS 已先缩小范围，此函数用于纯逻辑测试与二次防御。
 */
export function filterRuntimeSkills<T extends {
  status: string; ownerScope: string; tenantId: string | null;
}>(rows: readonly T[], tenantId: string): T[] {
  return rows.filter((row) => row.status === "published" &&
    (row.ownerScope === "platform" || (row.ownerScope === "tenant" && row.tenantId === tenantId)));
}