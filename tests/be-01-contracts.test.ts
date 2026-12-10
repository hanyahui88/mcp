import assert from "node:assert/strict";
import { test } from "node:test";
import { TenantContextContractSchema, ToolExecutionCommandSchema, ToolExecutionResultSchema } from "../packages/contracts/src/index.js";

test("BE-01 validates the shared tenant context transport contract", () => {
  const parsed = TenantContextContractSchema.parse({
    tenantId: "123e4567-e89b-42d3-a456-426614174000",
    userId: "123e4567-e89b-42d3-a456-426614174001",
    issuer: "https://identity.example.com",
    platformSubject: "subject-123",
    scopes: ["tools:execute"],
    requestId: "req-123",
    expiresAt: "2030-01-01T00:00:00.000Z"
  });
  assert.equal(parsed.platformSubject, "subject-123");
  assert.throws(() => TenantContextContractSchema.parse({ ...parsed, tenantId: "not-a-uuid" }));
  assert.throws(() => TenantContextContractSchema.parse({ ...parsed, untrusted: true }));
});

test("BE-01 rejects reserved identity and credential fields in tool arguments", () => {
  assert.equal(ToolExecutionCommandSchema.safeParse({ toolName: "search_records", arguments: { keyword: "test", page: 1 } }).success, true);
  for (const reserved of ["tenantId", "userId", "clientId", "authorizationId", "credentialId", "providerCredentialId", "connectionId", "baseUrl", "Authorization", "Cookie"]) {
    assert.equal(ToolExecutionCommandSchema.safeParse({ toolName: "search_records", arguments: { [reserved]: "untrusted-value" } }).success, false);
  }
  assert.equal(ToolExecutionCommandSchema.safeParse({
    toolName: "search_records", arguments: { filters: { USERID: "spoofed" } }
  }).success, false);
  assert.equal(ToolExecutionCommandSchema.safeParse({
    toolName: "search_records", arguments: {}, tenantId: "123e4567-e89b-42d3-a456-426614174000"
  }).success, false);
});

test("BE-01 validates stable tool execution result envelope", () => {
  assert.equal(ToolExecutionResultSchema.safeParse({ output: { records: [] } }).success, true);
  assert.equal(ToolExecutionResultSchema.safeParse({ output: {}, isError: true, internal: "no" }).success, false);
});
