import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  SkillModuleError,
  filterRuntimeSkills,
  parseSkillFrontmatter,
  skillContentDigest,
  validateSkillContent,
  validateSkillInput
} from "../apps/web/src/modules/skills/skill-contracts.js";

const isCode = (code: string) => (error: unknown) =>
  error instanceof SkillModuleError && error.code === code;

const skill = (overrides: Record<string, unknown> = {}) => ({
  name: "order-help",
  description: "Guide users through order operations",
  content: "---\nname: order-help\ndescription: Order help\n---\n\n# 订单帮助\n\n先查询订单状态。",
  ...overrides
});

test("BE-10 validates Skill name, description and content with a strict allowlist", () => {
  const parsed = validateSkillInput(skill());
  assert.equal(parsed.name, "order-help");
  assert.throws(() => validateSkillInput({ ...skill(), name: "Bad Name" }), isCode("SKILL_NAME_INVALID"));
  assert.throws(() => validateSkillInput({ ...skill(), ownerScope: "platform" }), isCode("VALIDATION_FAILED"));
  assert.throws(() => validateSkillInput({ ...skill(), content: "" }), isCode("SKILL_CONTENT_INVALID"));
  assert.throws(() => validateSkillInput({ ...skill(), description: "x".repeat(2001) }),
    isCode("SKILL_DESCRIPTION_INVALID"));
});

test("BE-10 rejects Skills containing business tokens, provider keys or private keys", () => {
  // 运行时拼接虚构样本，避免源代码提交被密钥扫描器误报。
  const samples = [
    "Authorization: Bearer " + "abcdefghijklmnopqrstuvwxyz",
    "api_key = " + "sk-" + "live-abcdefghijklmnop",
    "export ANTHROPIC_API_KEY=" + "sk-ant-" + "api03-abcdefghijklmnopqrstuvwxyz",
    "-----BEGIN RSA " + "PRIVATE KEY-----\nMIIE...\n-----END RSA " + "PRIVATE KEY-----",
    "AWS_KEY=" + "AKIA" + "ABCDEFGHIJKLMNOP"
  ];
  for (const content of samples) {
    assert.throws(() => validateSkillContent(content), isCode("SKILL_SENSITIVE_CONTENT"), content);
  }
  // 普通说明不应被误判。
  assert.doesNotThrow(() => validateSkillContent("调用工具时不要传递 Authorization 或业务 Token。"));
});

test("BE-10 error messages locate the line without echoing the secret value", () => {
  try {
    validateSkillContent("# 标题\nAuthorization: Bearer supersecretvalue123456\n");
    assert.fail("expected sensitive content rejection");
  } catch (error) {
    assert.equal(error instanceof SkillModuleError, true);
    assert.equal((error as Error).message.includes("supersecretvalue123456"), false);
    assert.equal((error as Error).message.includes("第 2 行"), true);
  }
});

test("BE-10 computes stable content digests for immutable versions", () => {
  const content = skill().content;
  assert.equal(skillContentDigest(content), skillContentDigest(content));
  assert.match(skillContentDigest(content), /^[0-9a-f]{64}$/);
  assert.notEqual(skillContentDigest(content), skillContentDigest(`${content}\n`));
});

test("BE-10 parses the existing trademark Skill frontmatter without changing it", async () => {
  const content = await readFile(new URL("../skills/trademark-import/SKILL.md", import.meta.url), "utf8");
  const frontmatter = parseSkillFrontmatter(content);
  assert.equal(frontmatter?.name, "trademark-import");
  assert.match(frontmatter?.description ?? "", /trademark Excel spreadsheet/);
  // 现有 Skill 正文必须通过敏感信息扫描，保证运行时兼容。
  assert.doesNotThrow(() => validateSkillContent(content));
});

test("BE-10 exposes only published platform Skills and published Skills of the current tenant", () => {
  const rows = [
    { id: "platform", ownerScope: "platform", tenantId: null, status: "published" },
    { id: "platform-draft", ownerScope: "platform", tenantId: null, status: "draft" },
    { id: "tenant-a", ownerScope: "tenant", tenantId: "tenant-a", status: "published" },
    { id: "tenant-a-draft", ownerScope: "tenant", tenantId: "tenant-a", status: "draft" },
    { id: "tenant-b", ownerScope: "tenant", tenantId: "tenant-b", status: "published" }
  ];
  assert.deepEqual(filterRuntimeSkills(rows, "tenant-a").map((row) => row.id), ["platform", "tenant-a"]);
});