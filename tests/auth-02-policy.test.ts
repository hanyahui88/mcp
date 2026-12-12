import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AuthorizationPolicyError,
  assertPlatformAdmin,
  assertTenantAction,
  canDiscoverTool,
  canExecuteTool,
  hasMcpScope,
  requiredMcpScope,
  tenantActionAllowed,
  type TenantAction
} from "../apps/web/src/modules/authorization/policy.js";

const ALL: TenantAction[] = [
  "tenant.read", "tenant.update", "tenant.delete", "tenant.transfer_owner",
  "member.read", "member.invite", "member.manage", "connection.read", "connection.manage",
  "credential.read", "credential.manage_shared", "tool.read", "tool.manage",
  "provider.read", "provider.manage", "skill.read", "skill.manage",
  "task.read", "task.create", "task.cancel", "file.read", "file.upload", "file.delete",
  "audit.read", "usage.read"
];

test("AUTH-02 owner/admin/member matrix is enforced server-side", () => {
  for (const action of ALL) assert.equal(tenantActionAllowed("owner", action), true, action);
  assert.equal(tenantActionAllowed("admin", "connection.manage"), true);
  assert.equal(tenantActionAllowed("admin", "credential.manage_shared"), true);
  assert.equal(tenantActionAllowed("admin", "tenant.delete"), false);
  assert.equal(tenantActionAllowed("admin", "tenant.transfer_owner"), false);
  assert.equal(tenantActionAllowed("member", "task.create"), true);
  assert.equal(tenantActionAllowed("member", "connection.manage"), false);
  assert.equal(tenantActionAllowed("member", "credential.manage_shared"), false);
  assert.equal(tenantActionAllowed("member", "tool.manage"), false);
  assert.equal(tenantActionAllowed("member", "audit.read"), false);
  assert.throws(() => assertTenantAction("member", "provider.manage"),
    (error: unknown) => error instanceof AuthorizationPolicyError && error.status === 403);
  assert.doesNotThrow(() => assertTenantAction("admin", "skill.manage"));
});

test("AUTH-02 platform admin does not bypass platform-admin activation", () => {
  assert.doesNotThrow(() => assertPlatformAdmin(true));
  assert.throws(() => assertPlatformAdmin(false),
    (error: unknown) => error instanceof AuthorizationPolicyError && error.code === "PLATFORM_ADMIN_REQUIRED");
});

test("AUTH-02 discovery and execution require different MCP scopes", () => {
  assert.equal(requiredMcpScope("list"), "tools:read");
  assert.equal(requiredMcpScope("call"), "tools:call");
  assert.equal(hasMcpScope(["tools:read"], "list"), true);
  assert.equal(hasMcpScope(["tools:read"], "call"), false);
  assert.equal(hasMcpScope(["tools:call"], "call"), true);
});

test("AUTH-02 discovery is limited to published visible tools and execution adds Scope", () => {
  const rows = [
    { status: "published", ownerScope: "platform", tenantId: null },
    { status: "published", ownerScope: "tenant", tenantId: "tenant-a" },
    { status: "draft", ownerScope: "tenant", tenantId: "tenant-a" },
    { status: "published", ownerScope: "tenant", tenantId: "tenant-b" }
  ];
  assert.equal(canDiscoverTool(rows[0]!, "tenant-a"), true);
  assert.equal(canDiscoverTool(rows[1]!, "tenant-a"), true);
  assert.equal(canDiscoverTool(rows[2]!, "tenant-a"), false);
  assert.equal(canDiscoverTool(rows[3]!, "tenant-a"), false);
  assert.equal(canExecuteTool({ ...rows[1]!, tenantIdContext: "tenant-a", scopes: ["tools:call"] }), true);
  assert.equal(canExecuteTool({ ...rows[1]!, tenantIdContext: "tenant-a", scopes: ["tools:read"] }), false);
  assert.equal(canExecuteTool({ ...rows[0]!, tenantIdContext: "tenant-a", scopes: ["tools:call"] }), true);
});