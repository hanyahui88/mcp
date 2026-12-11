import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ToolRegistryValidationError,
  filterDiscoverableTools,
  validateToolDefinition
} from "../apps/web/src/modules/tools/registry/tool-registry-contracts.js";
import {
  PlatformAdminAuthorizer,
  ToolRegistryAuthorizationError,
  requireTenantToolManager
} from "../apps/web/src/modules/tools/registry/tool-registry-authorizer.js";
import type { PlatformSession } from "../apps/web/src/modules/identity/identity-service.js";
import type { PlatformAdminRepository } from "../packages/database/src/repositories/platform-admin-repository.js";

const definition = () => ({
  namespace: "crm",
  internalName: "lookup_customer",
  externalName: "lookup_customer",
  description: "Find a customer",
  riskLevel: "low",
  connectionId: null,
  inputSchema: {
    type: "object",
    properties: { customerId: { type: "string", description: "Customer identifier" } },
    required: ["customerId"],
    additionalProperties: false
  },
  executionConfig: { method: "GET", path: "/customers/{customerId}", timeoutMs: 5000 },
  responseMapping: null,
  confirmationPolicy: { required: false },
  idempotencyPolicy: { enabled: false }
});

test("BE-06 validates a constrained Tool Definition and JSON Schema snapshot", () => {
  const parsed = validateToolDefinition(definition());
  assert.equal(parsed.namespace, "crm");
  assert.equal(parsed.inputSchema.type, "object");
  assert.equal(parsed.executionConfig.method, "GET");
});

test("BE-06 rejects client-controlled identity fields and unsupported Tool config", () => {
  assert.throws(() => validateToolDefinition({ ...definition(), tenantId: "tenant" }),
    (error: unknown) => error instanceof ToolRegistryValidationError && error.code === "TOOL_INPUT_UNEXPECTED_FIELD");
  assert.throws(() => validateToolDefinition({
    ...definition(), inputSchema: { type: "object", properties: { secret: { $ref: "https://evil.test/schema" } } }
  }), ToolRegistryValidationError);
  assert.throws(() => validateToolDefinition({
    ...definition(), executionConfig: { method: "GET", baseUrl: "https://attacker.test" }
  }), ToolRegistryValidationError);
  assert.throws(() => validateToolDefinition({
    ...definition(), executionConfig: { method: "GET", headers: { authorization: "Bearer secret" } }
  }), ToolRegistryValidationError);
});

test("BE-06 rejects invalid tool namespace, names and connection identifiers", () => {
  assert.throws(() => validateToolDefinition({ ...definition(), namespace: "Bad Namespace" }), ToolRegistryValidationError);
  assert.throws(() => validateToolDefinition({ ...definition(), externalName: "has spaces" }), ToolRegistryValidationError);
  assert.throws(() => validateToolDefinition({ ...definition(), connectionId: "not-a-uuid" }), ToolRegistryValidationError);
});

test("BE-06 discovers only published platform tools and published tools in the current tenant", () => {
  const rows = [
    { id: "platform", ownerScope: "platform", tenantId: null, status: "published" },
    { id: "tenant-a", ownerScope: "tenant", tenantId: "tenant-a", status: "published" },
    { id: "tenant-b", ownerScope: "tenant", tenantId: "tenant-b", status: "published" },
    { id: "draft", ownerScope: "tenant", tenantId: "tenant-a", status: "draft" },
    { id: "disabled", ownerScope: "tenant", tenantId: "tenant-a", status: "disabled" }
  ];
  assert.deepEqual(filterDiscoverableTools(rows, "tenant-a").map((row) => row.id), ["platform", "tenant-a"]);
});

const session = (expiresAt = new Date(Date.now() + 60_000)): PlatformSession => ({
  sessionId: "session", userId: "00000000-0000-4000-8000-000000000001",
  issuer: "https://issuer.example.test", subject: "subject", displayName: "Admin",
  emailSnapshot: null, expiresAt
});

test("BE-06 trusts only the active platform admin repository record", async () => {
  const activeRepository = { isActive: async () => true } as unknown as PlatformAdminRepository;
  const deniedRepository = { isActive: async () => false } as unknown as PlatformAdminRepository;
  assert.equal((await new PlatformAdminAuthorizer(activeRepository).authorize(session())).userId, session().userId);
  await assert.rejects(
    new PlatformAdminAuthorizer(deniedRepository).authorize(session()),
    (error: unknown) => error instanceof ToolRegistryAuthorizationError && error.code === "PLATFORM_ADMIN_REQUIRED"
  );
});

test("BE-06 rejects expired sessions and tenant members cannot manage tools", async () => {
  const repository = { isActive: async () => true } as unknown as PlatformAdminRepository;
  await assert.rejects(
    new PlatformAdminAuthorizer(repository).authorize(session(new Date(1))),
    (error: unknown) => error instanceof ToolRegistryAuthorizationError && error.code === "AUTHENTICATION_REQUIRED"
  );
  assert.throws(() => requireTenantToolManager("member"), ToolRegistryAuthorizationError);
  assert.doesNotThrow(() => requireTenantToolManager("owner"));
  assert.doesNotThrow(() => requireTenantToolManager("admin"));
});
