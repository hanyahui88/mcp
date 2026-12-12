import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createSaasSkillSource } from "../apps/mcp-server/src/internal-api/skills-catalog.js";
import type {
  InternalApiIdentity, RemoteSkill, RemoteSkillSummary, WebInternalApiClient
} from "../apps/mcp-server/src/internal-api/client.js";

const content = "---\nname: order-help\ndescription: Order help\n---\n\n# Order help\n";
const digest = createHash("sha256").update(content, "utf8").digest("hex");
const summary: RemoteSkillSummary = {
  skillId: "skill-1", name: "order-help", description: "Order help",
  version: 3, ownerScope: "tenant", contentDigest: digest,
  contentSize: Buffer.byteLength(content, "utf8")
};
const remote: RemoteSkill = { ...summary, content };
const identity: InternalApiIdentity = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  issuer: "https://issuer.example.test", subject: "subject",
  authorizationId: "00000000-0000-4000-8000-000000000003",
  scopes: ["tools:read"], requestId: "be10-saas-skill"
};

function client(overrides: Partial<WebInternalApiClient> = {}) {
  const calls: Array<{ method: string; identity: InternalApiIdentity; name?: string }> = [];
  const value = {
    async listSkills(input: InternalApiIdentity) {
      calls.push({ method: "list", identity: input });
      return [summary];
    },
    async getSkill(input: InternalApiIdentity, name: string) {
      calls.push({ method: "get", identity: input, name });
      return remote;
    },
    ...overrides
  } as unknown as WebInternalApiClient;
  return { value, calls };
}

test("BE-10 SaaS SkillSource lists published entries with SDK digest and size metadata", async () => {
  const mock = client();
  const source = createSaasSkillSource(mock.value, identity);
  const result = await source.list({}, {} as never);
  assert.equal(result.skills.length, 1);
  assert.equal(result.skills[0]?.uri, "skill://saas/order-help/SKILL.md");
  assert.deepEqual(result.skills[0]?.frontmatter, { name: "order-help", description: "Order help" });
  assert.deepEqual(result.skills[0]?.resources, [{
    uri: "skill://saas/order-help/SKILL.md", digest: `sha256:${digest}`,
    size: Buffer.byteLength(content, "utf8")
  }]);
  assert.equal(mock.calls[0]?.identity, identity);
});

test("BE-10 SaaS SkillSource resolves get/read using the request tenant identity", async () => {
  const mock = client();
  const source = createSaasSkillSource(mock.value, identity);
  const uri = "skill://saas/order-help/SKILL.md";
  const entry = await source.get(uri, {} as never);
  const read = await source.read(uri, {} as never);
  assert.equal(entry?.frontmatter.name, "order-help");
  assert.deepEqual(read, { text: content, mimeType: "text/markdown" });
  assert.equal(mock.calls.every((call) => call.identity === identity && call.name === "order-help"), true);
});

test("BE-10 SaaS SkillSource rejects non-canonical paths and tampered content", async () => {
  const mock = client({
    async getSkill() { return { ...remote, content: content + "tampered" }; }
  });
  const source = createSaasSkillSource(mock.value, identity);
  assert.equal(await source.get("skill://saas/../other/SKILL.md", {} as never), undefined);
  await assert.rejects(source.read("skill://saas/order-help/SKILL.md", {} as never),
    /integrity verification failed/);
});
