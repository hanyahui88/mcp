import assert from "node:assert/strict";
import test from "node:test";
import { ConnectionServiceError, validateConnectionInput } from "./connection-service.js";

const valid = {
  name: "ERP Production",
  systemType: "rest",
  environment: "production",
  baseUrl: "https://erp.example.com/api",
  authType: "bearer",
  fallbackPolicy: "user_only",
  timeoutMs: 10_000
};

test("accepts a valid business connection configuration", () => {
  assert.deepEqual(validateConnectionInput(valid), valid);
});

test("rejects tenant and credential fields at the connection API boundary", () => {
  assert.throws(
    () => validateConnectionInput({ ...valid, tenantId: "00000000-0000-4000-8000-000000000001" }),
    (error: unknown) => error instanceof ConnectionServiceError && error.code === "VALIDATION_FAILED"
  );
  assert.throws(
    () => validateConnectionInput({ ...valid, token: "must-not-be-accepted" }),
    (error: unknown) => error instanceof ConnectionServiceError && error.code === "VALIDATION_FAILED"
  );
});

test("rejects invalid environment, auth type, and out-of-policy timeout", () => {
  for (const patch of [
    { environment: "local" },
    { authType: "arbitrary-header" },
    { timeoutMs: 120_001 }
  ]) {
    assert.throws(
      () => validateConnectionInput({ ...valid, ...patch }),
      (error: unknown) => error instanceof ConnectionServiceError && error.code === "VALIDATION_FAILED"
    );
  }
});

test("requires at least one valid field for a partial update", () => {
  assert.throws(
    () => validateConnectionInput({}, true),
    (error: unknown) => error instanceof ConnectionServiceError && error.code === "VALIDATION_FAILED"
  );
  assert.deepEqual(validateConnectionInput({ name: "  CRM  " }, true), { name: "CRM" });
});
