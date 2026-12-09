/**
 * 通过官方 MCP Skills Client 发现并读取远端 Skill。
 *
 * SkillsClient 会验证服务器发布的文件清单、文件大小、摘要及 SKILL.md frontmatter；
 * 本模块不手工拼装 skills/list 或 resources/read 请求，避免偏离官方扩展协议。
 */

import type { Client } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";

/** 已验证的 Skill 内容，适合注入模型上下文。 */
export interface LoadedSkill {
  name: string;
  description: string;
  uri: string;
  content: string;
  verified: boolean;
}

/**
 * 列出远端 Skills 并按需读取其 SKILL.md。
 *
 * @param client 已连接的 MCP Client；调用前必须完成 client.connect(transport)。
 * @returns 经过 SDK 摘要与 frontmatter 校验的 Skill 正文。
 * @throws 服务端发布了无效 Skill、内容摘要不匹配或网络请求失败时抛出异常。
 */
export async function discoverSkills(client: Client): Promise<LoadedSkill[]> {
  const skillsClient = new SkillsClient(client, { skipInvalid: false });

  if (!skillsClient.supported) {
    return [];
  }

  const listing = await skillsClient.list();
  const loaded: LoadedSkill[] = [];

  for (const entry of listing.skills) {
    // 逐个读取由服务端声明的 SKILL.md；SDK 会校验 digest 和 frontmatter。
    const file = await skillsClient.read(entry);
    if (!file.text) {
      throw new Error(`Skill ${entry.frontmatter.name} 的 SKILL.md 没有可用文本内容。`);
    }

    loaded.push({
      name: entry.frontmatter.name,
      description: entry.frontmatter.description,
      uri: entry.uri,
      content: file.text,
      verified: file.verified
    });
  }

  return loaded;
}

/**
 * 根据 Skill 名称、描述和正文中的关键词进行轻量匹配。
 *
 * 这是确定性的初始匹配器，不调用模型，也不自动执行任何工具。
 * 后续可替换为向量检索或模型重排，但匹配结果仍需由 Runtime 的加载策略控制。
 */
export function matchSkill(
  userMessage: string,
  skills: LoadedSkill[]
): LoadedSkill | undefined {
  const query = normalize(userMessage);
  if (!query) return undefined;

  let best: { skill: LoadedSkill; score: number } | undefined;

  for (const skill of skills) {
    const searchable = normalize(`${skill.name} ${skill.description} ${skill.content}`);
    const tokens = new Set(query.split(/\s+/).filter(Boolean));
    let score = 0;

    for (const token of tokens) {
      if (searchable.includes(token)) score++;
    }

    // 中文任务经常没有空格，直接检测原始查询是否包含 Skill 名称也很重要。
    if (userMessage.includes(skill.name)) score += 3;
    if (score > 0 && (!best || score > best.score)) best = { skill, score };
  }

  return best?.skill;
}

/** 统一大小写并折叠空白，减少匹配时的格式差异。 */
function normalize(value: string): string {
  return value.toLocaleLowerCase().replace(/\s+/g, " ").trim();
}
