import assert from "node:assert/strict";
import test from "node:test";
import type { TenantRepository, TenantMembership } from "@mcp/database";
import { TenantAccessError, TenantContextFactory, TenantService } from "./tenant-service.js";

const userId = "11111111-1111-4111-8111-111111111111";
const tenantId = "22222222-2222-4222-8222-222222222222";
const session = {
  sessionId: "session", userId, issuer: "https://issuer.example.com",
  subject: "subject-1", displayName: "Test User", emailSnapshot: "user@example.com",
  expiresAt: new Date(Date.now() + 60_000)
};
const activeMembership: TenantMembership = {
  tenantId, tenantName: "Acme", tenantSlug: "acme", tenantStatus: "active",
  userId, role: "owner", membershipStatus: "active"
};

function repository(overrides: Partial<Record<keyof TenantRepository, unknown>> = {}) {
  return {
    resolveMembership: async () => activeMembership,
    listForUser: async () => [activeMembership],
    createTenant: async (input: unknown) => input,
    listMembers: async () => [],
    updateMemberRole: async () => ({ id: "member", role: "member" }),
    transferOwnership: async () => ({ id: "member", userId: "new-owner", role: "owner" }),
    removeMember: async () => ({ id: "member" }),
    createInvitation: async (input: unknown) => input,
    revokeInvitation: async () => ({ id: "invite" }),
    acceptInvitation: async () => ({ id: "member", tenantId, role: "member" }),
    ...overrides
  } as unknown as TenantRepository;
}

test("TenantContextFactory derives immutable context from current database membership", async () => {
  const factory = new TenantContextFactory(repository());
  const context = await factory.create(session, tenantId, "req_123");
  assert.equal(context.userId, userId);
  assert.equal(context.tenantId, tenantId);
  assert.equal(context.platformSubject, "subject-1");
  assert.ok(Object.isFrozen(context));
  assert.ok(Object.isFrozen(context.scopes));
});

test("TenantContextFactory rejects revoked or absent membership", async () => {
  const factory = new TenantContextFactory(repository({
    resolveMembership: async () => null
  }));
  await assert.rejects(() => factory.create(session, tenantId, "req_123"),
    (error: unknown) => error instanceof TenantAccessError && error.code === "TENANT_MEMBERSHIP_REQUIRED");
});

test("TenantContextFactory rejects suspended tenant", async () => {
  const factory = new TenantContextFactory(repository({
    resolveMembership: async () => ({ ...activeMembership, tenantStatus: "suspended" })
  }));
  await assert.rejects(() => factory.create(session, tenantId, "req_123"),
    (error: unknown) => error instanceof TenantAccessError && error.code === "TENANT_ACCESS_SUSPENDED");
});

test("only Owner can change member roles; Member cannot invite", async () => {
  const ownerService = new TenantService(repository());
  const changed = await ownerService.changeRole(session, tenantId, "44444444-4444-4444-8444-444444444444", "admin", "req_123");
  assert.deepEqual(changed, { id: "member", role: "member" });
  const transferred = await ownerService.changeRole(session, tenantId, "55555555-5555-4555-8555-555555555555", "owner", "req_124");
  assert.deepEqual(transferred, { id: "member", userId: "new-owner", role: "owner" });

  const memberSession = { ...session, userId: "33333333-3333-4333-8333-333333333333" };
  const memberService = new TenantService(repository({
    resolveMembership: async () => ({ ...activeMembership, userId: memberSession.userId, role: "member" })
  }));
  await assert.rejects(() => memberService.changeRole(memberSession, tenantId, "44444444-4444-4444-8444-444444444444", "admin", "req_123"),
    (error: unknown) => error instanceof TenantAccessError && error.code === "AUTHORIZATION_DENIED");
  await assert.rejects(() => memberService.invite(memberSession, tenantId, "invite@example.com", "member", "req_123"),
    (error: unknown) => error instanceof TenantAccessError && error.code === "AUTHORIZATION_DENIED");
});

test("invitation requires verified OIDC email snapshot", async () => {
  const service = new TenantService(repository());
  await assert.rejects(() => service.acceptInvitation({ ...session, emailSnapshot: null }, "x".repeat(43)),
    (error: unknown) => error instanceof TenantAccessError && error.code === "VERIFIED_EMAIL_REQUIRED");
});
