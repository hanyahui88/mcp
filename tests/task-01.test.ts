import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TaskModuleError,
  canonicalJson,
  isTerminalTaskStatus,
  nextOutboxRetryDelay,
  taskRequestHash,
  validateTaskCreateInput
} from "../apps/web/src/modules/tasks/task-contracts.js";

const toolId = "00000000-0000-4000-8000-000000000010";
const versionId = "00000000-0000-4000-8000-000000000011";

const input = (overrides: Record<string, unknown> = {}) => ({
  toolId,
  toolVersionId: versionId,
  input: { customerId: "c-1" },
  idempotencyKey: "idem-1",
  ...overrides
});

const isCode = (code: string) => (error: unknown) =>
  error instanceof TaskModuleError && error.code === code;

test("TASK-01 validates task creation with a strict allowlist and required idempotency key", () => {
  const parsed = validateTaskCreateInput(input());
  assert.equal(parsed.toolId, toolId);
  assert.equal(parsed.connectionId, null);
  assert.equal(parsed.idempotencyKey, "idem-1");
  assert.throws(() => validateTaskCreateInput({ ...input(), tenantId: "forged" }), isCode("VALIDATION_FAILED"));
  assert.throws(() => validateTaskCreateInput(input({ idempotencyKey: "" })), isCode("IDEMPOTENCY_KEY_REQUIRED"));
  assert.throws(() => validateTaskCreateInput(input({ toolId: "bad" })), isCode("VALIDATION_FAILED"));
  assert.throws(() => validateTaskCreateInput(input({ input: [] })), isCode("VALIDATION_FAILED"));
  assert.throws(() => validateTaskCreateInput(input({ expiresAt: new Date(1).toISOString() })),
    isCode("VALIDATION_FAILED"));
});

test("TASK-01 canonical JSON is key-order independent and rejects unsafe values", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(canonicalJson({ a: 1 }), canonicalJson({ a: 1 }));
  assert.throws(() => canonicalJson({ value: Number.NaN }), isCode("VALIDATION_FAILED"));
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalJson(cyclic), isCode("VALIDATION_FAILED"));
});

test("TASK-01 request hash binds the tool and payload but not the idempotency key", () => {
  const first = validateTaskCreateInput(input());
  const same = validateTaskCreateInput(input({ idempotencyKey: "other-key" }));
  const different = validateTaskCreateInput(input({ input: { customerId: "c-2" } }));
  assert.equal(taskRequestHash(first), taskRequestHash(same));
  assert.notEqual(taskRequestHash(first), taskRequestHash(different));
  assert.match(taskRequestHash(first), /^[0-9a-f]{64}$/);
});

test("TASK-01 classifies terminal states", () => {
  for (const status of ["succeeded", "failed", "cancelled", "expired"]) {
    assert.equal(isTerminalTaskStatus(status), true, status);
  }
  for (const status of ["queued", "running"]) assert.equal(isTerminalTaskStatus(status), false, status);
});

test("TASK-01 applies bounded exponential backoff with jitter", () => {
  const noJitter = () => 0.5;
  const delays = [1, 2, 3, 4, 5].map((attempt) => nextOutboxRetryDelay(attempt, noJitter));
  for (let index = 1; index < delays.length; index += 1) {
    assert.ok((delays[index] ?? 0) >= (delays[index - 1] ?? 0));
  }
  assert.equal(delays[0], 1000);
  assert.equal(Math.round(nextOutboxRetryDelay(20, noJitter)), 300_000);
  assert.ok(nextOutboxRetryDelay(1, () => 0) >= 250);
  assert.ok(nextOutboxRetryDelay(1, () => 1) <= 1200);
});