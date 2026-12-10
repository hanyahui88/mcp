import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTenantContextActive, createTenantContext, DomainError } from "../packages/core/src/index.js";

const validInput = () => ({
  tenantId: "123e4567-e89b-42d3-a456-426614174000",
  userId: "123e4567-e89b-42d3-a456-426614174001",
  issuer: "https://identity.example.com/",
  platformSubject: "subject-123",
  clientId: "mcp-client",
  authorizationId: "authorization-123",
  scopes: ["tools:read", "tools:execute"],
  requestId: "req-123",
  expiresAt: Date.parse("2030-01-01T00:00:00.000Z")
});

test("BE-01 creates normalized immutable tenant context without rewriting issuer", () => {
  const input = validInput();
  const context = createTenantContext(input);
  assert.equal(context.tenantId, input.tenantId);
  assert.equal(context.issuer, input.issuer);
  assert.equal(context.platformSubject, input.platformSubject);
  assert.deepEqual(context.scopes, input.scopes);
  assert.equal(Object.isFrozen(context), true);
  assert.equal(Object.isFrozen(context.scopes), true);
  assert.equal(context.expiresAt, input.expiresAt);
});

test("BE-01 rejects invalid identity identifiers and non-HTTPS issuers", () => {
  assert.throws(() => createTenantContext({ ...validInput(), tenantId: "not-a-uuid" }),
    (error: unknown) => error instanceof DomainError && error.code === "INVALID_TENANT_CONTEXT");
  assert.throws(() => createTenantContext({ ...validInput(), issuer: "http://identity.example.com" }),
    (error: unknown) => error instanceof DomainError && error.code === "INVALID_TENANT_CONTEXT");
});

test("BE-01 permits loopback HTTP issuer for local mock identity only", () => {
  const context = createTenantContext({ ...validInput(), issuer: "http://localhost:4444/" });
  assert.equal(context.issuer, "http://localhost:4444/");
});

test("BE-01 rejects duplicate scopes and malformed request identifiers", () => {
  assert.throws(() => createTenantContext({ ...validInput(), scopes: ["tools:read", "tools:read"] }));
  assert.throws(() => createTenantContext({ ...validInput(), requestId: "bad request id" }));
});

test("BE-01 rejects expired tenant contexts at service boundary", () => {
  const context = createTenantContext({ ...validInput(), expiresAt: Date.parse("2025-01-01T00:00:00.000Z") });
  assert.throws(() => assertTenantContextActive(context, Date.parse("2026-01-01T00:00:00.000Z")),
    (error: unknown) => error instanceof DomainError && error.code === "TENANT_CONTEXT_EXPIRED");
});
