import { createHash } from "node:crypto";
import {
  SkillsExtension,
  type Skill,
  type SkillSource
} from "@modelcontextprotocol/server/ext/skills";
import {
  InternalApiError,
  type InternalApiIdentity,
  type RemoteSkill,
  type RemoteSkillSummary,
  type WebInternalApiClient
} from "./client.js";

const BASE_URI = "skill://saas/";
const SKILL_NAME = /^[a-z][a-z0-9-]{0,159}$/;

function skillUri(name: string): string {
  return `${BASE_URI}${name}/SKILL.md`;
}

function skillNameFromUri(uri: string): string | undefined {
  if (!uri.startsWith(BASE_URI)) return undefined;
  const path = uri.slice(BASE_URI.length);
  const match = /^([a-z][a-z0-9-]{0,159})\/SKILL\.md$/.exec(path);
  return match?.[1];
}

function toSkillEntry(value: RemoteSkillSummary): Skill {
  if (!SKILL_NAME.test(value.name) || !/^[a-f0-9]{64}$/.test(value.contentDigest) ||
      !Number.isSafeInteger(value.contentSize) || value.contentSize < 1) {
    throw new Error("Web returned invalid published Skill metadata");
  }
  const uri = skillUri(value.name);
  return {
    uri,
    frontmatter: { name: value.name, description: value.description },
    resources: [{ uri, digest: `sha256:${value.contentDigest}`, size: value.contentSize }]
  };
}

function verifyContent(skill: RemoteSkill): void {
  const digest = createHash("sha256").update(skill.content, "utf8").digest("hex");
  const size = Buffer.byteLength(skill.content, "utf8");
  if (digest !== skill.contentDigest || size !== skill.contentSize) {
    throw new Error("Published Skill content integrity verification failed");
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof InternalApiError && error.status === 404;
}

/** SaaS SkillSource：每个 MCP HTTP 请求绑定自己的租户身份，不共享租户内容缓存。 */
export function createSaasSkillSource(
  client: WebInternalApiClient,
  identity: InternalApiIdentity
): SkillSource {
  return {
    async list() {
      const skills = await client.listSkills(identity);
      return { skills: skills.map(toSkillEntry) };
    },
    async get(uri) {
      const name = skillNameFromUri(uri);
      if (!name) return undefined;
      try {
        const skill = await client.getSkill(identity, name);
        verifyContent(skill);
        return toSkillEntry(skill);
      } catch (error) {
        if (isNotFound(error)) return undefined;
        throw error;
      }
    },
    async read(uri) {
      const name = skillNameFromUri(uri);
      if (!name) return undefined;
      try {
        const skill = await client.getSkill(identity, name);
        verifyContent(skill);
        return { text: skill.content, mimeType: "text/markdown" };
      } catch (error) {
        if (isNotFound(error)) return undefined;
        throw error;
      }
    }
  };
}

/** 仅使用私有零 TTL 缓存，发布/撤销/成员变更会在下次请求重新向 Web 验权。 */
export function createSaasSkillExtension(
  client: WebInternalApiClient,
  identity: InternalApiIdentity
): SkillsExtension {
  return new SkillsExtension({
    source: createSaasSkillSource(client, identity),
    baseUri: BASE_URI,
    cacheHint: { ttlMs: 0, cacheScope: "private" },
    strict: true
  });
}
