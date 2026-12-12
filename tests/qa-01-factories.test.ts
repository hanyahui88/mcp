import assert from "node:assert/strict";
import { test } from "node:test";
import { validateToolDefinition } from "../apps/web/src/modules/tools/registry/tool-registry-contracts.js";
import { validateProviderConfigInput } from "../apps/web/src/modules/providers/provider-contracts.js";
import { validateSkillInput } from "../apps/web/src/modules/skills/skill-contracts.js";
import { validateTaskCreateInput } from "../apps/web/src/modules/tasks/task-contracts.js";
import {
  connectionFixture,
  fileFixture,
  ids,
  providerConfigFixture,
  skillFixture,
  taskCreateFixture,
  tenantFixture,
  toolDefinitionFixture,
  userFixture
} from "./support/factories.js";

test("QA-01 factories produce synthetic data accepted by domain validators", () => {
  assert.doesNotThrow(() => validateToolDefinition(toolDefinitionFixture()));
  assert.doesNotThrow(() => validateProviderConfigInput(providerConfigFixture()));
  assert.doesNotThrow(() => validateSkillInput(skillFixture()));
  assert.doesNotThrow(() => validateTaskCreateInput(taskCreateFixture()));
  assert.equal(connectionFixture().baseUrl, "https://crm.example.test/api");
  assert.equal(fileFixture().checksumSha256.length, 64);
});

test("QA-01 factories never reuse identifiers or reference real user data", () => {
  const generated = ids(25);
  assert.equal(new Set(generated).size, 25);
  const user = userFixture();
  assert.match(user.email, /@example\.test$/);
  const tenant = tenantFixture({ createdBy: user.userId });
  assert.equal(tenant.createdBy, user.userId);
  assert.notEqual(tenant.tenantId, user.userId);
  for (const value of [...generated, user.userId, tenant.tenantId]) {
    assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  }
});