import assert from "node:assert/strict";
import { test } from "node:test";
import { TenantAccessError, TenantService } from "../apps/web/src/modules/tenant/tenant-service.js";
import type { PlatformSession } from "../apps/web/src/modules/identity/identity-service.js";
import type { TenantRepository } from "@mcp/database";
import { apiError } from "../apps/web/src/server/api-response.js";

const userId = "00000000-0000-4000-8000-000000000001";
const tenantId = "00000000-0000-4000-8000-000000000002";
const session: PlatformSession = {
  sessionId: "session-1", userId, issuer: "https://issuer.example.test",
  subject: "subject-1", displayName: "Owner", emailSnapshot: "owner@example.test",
  expiresAt: new Date(Date.now() + 60_000)
};
function membership(role: "owner" | "admin" | "member" = "owner") {
  return {
    tenantId, tenantName: "Example", tenantSlug: "example", tenantStatus: "active",
    userId, role, membershipStatus: "active"
  };
}
function service(overrides: Record<string, unknown> = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const repository = {
    async resolveMembership(...args: unknown[]) { calls.push({ method: "resolveMembership", args }); return membership(); },
    async listForUser(...args: unknown[]) { calls.push({ method: "listForUser", args }); return [membership()]; },
    async getTenant(...args: unknown[]) { calls.push({ method: "getTenant", args }); return { id: tenantId, name: "Example", slug: "example" }; },
    async updateTenant(...args: unknown[]) { calls.push({ method: "updateTenant", args }); return { id: tenantId, name: "Updated", slug: "updated" }; },
    ...overrides
  } as unknown as TenantRepository;
  return { service: new TenantService(repository), calls };
}

test("API-03 tenant detail requires active membership and returns current role", async () => {
  const mock = service();
  const result = await mock.service.get(session, tenantId, "req-1");
  assert.equal(result.tenant.id, tenantId);
  assert.equal(result.role, "owner");
  assert.equal(mock.calls.some((call) => call.method === "getTenant"), true);
});

test("API-03 tenant update normalizes allowed fields and delegates transactional authorization", async () => {
  const mock = service();
  const result = await mock.service.update(session, tenantId, { name: "  Updated  ", slug: "  NEW-SLUG " }, "req-2");
  assert.equal(result.slug, "updated");
  const update = mock.calls.find((call) => call.method === "updateTenant");
  assert.deepEqual(update?.args, [tenantId, userId, { name: "Updated", slug: "new-slug" }]);
});

test("API-03 tenant update rejects members and invalid or empty patches", async () => {
  const memberRepository = {
    async resolveMembership() { return membership("member"); }
  } as unknown as TenantRepository;
  const memberService = new TenantService(memberRepository);
  await assert.rejects(memberService.update(session, tenantId, { name: "New" }, "req-3"),
    (error: unknown) => error instanceof TenantAccessError && error.code === "AUTHORIZATION_DENIED");
  const mock = service();
  await assert.rejects(mock.service.update(session, tenantId, { slug: "INVALID SLUG" }, "req-4"),
    (error: unknown) => error instanceof TenantAccessError && error.code === "VALIDATION_FAILED");
  await assert.rejects(mock.service.update(session, tenantId, {}, "req-5"),
    (error: unknown) => error instanceof TenantAccessError && error.code === "VALIDATION_FAILED");
});

test("API-03 tenant update maps duplicate slug conflicts to a stable 409 code", async () => {
  const mock = service({
    async updateTenant() { throw Object.assign(new Error("duplicate"), { code: "23505" }); }
  });
  await assert.rejects(mock.service.update(session, tenantId, { slug: "taken-slug" }, "req-6"),
    (error: unknown) => error instanceof TenantAccessError &&
      error.code === "TENANT_SLUG_TAKEN" && error.status === 409);
});

test("API-03 tenant errors use the standard requestId error envelope", async () => {
  const response = apiError(new TenantAccessError("AUTHORIZATION_DENIED", 403), "req-api-03");
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    code: "AUTHORIZATION_DENIED", message: "请求处理失败", requestId: "req-api-03"
  });
  assert.equal(response.headers.get("x-request-id"), "req-api-03");
});


test("API-03 default tenant resolution selects the first active membership and revalidates it", async () => {
  const mock = service();
  const result = await mock.service.resolveDefault(session, "req-default");
  assert.deepEqual(result, { tenantId, role: "owner" });
  assert.equal(mock.calls.some((call) => call.method === "listForUser"), true);
  assert.equal(mock.calls.some((call) => call.method === "resolveMembership"), true);
});

test("API-03 default tenant resolution ignores inactive memberships and returns null when none remain", async () => {
  const mock = service({
    async listForUser() {
      return [
        { ...membership(), tenantId: "00000000-0000-4000-8000-000000000003", tenantStatus: "suspended" },
        { ...membership(), membershipStatus: "suspended" }
      ];
    }
  });
  assert.equal(await mock.service.resolveDefault(session, "req-empty"), null);
  assert.equal(mock.calls.some((call) => call.method === "resolveMembership"), false);
});
