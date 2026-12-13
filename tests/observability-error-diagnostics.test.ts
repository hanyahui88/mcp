import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeLogText, serializeErrorForLog } from "../packages/observability/src/index.js";

test("serializes nested causes with stack while redacting inline credentials", () => {
  const cause = new Error("upstream rejected Authorization: Bearer super-secret-token");
  const error = new Error("connection validation failed", { cause });
  const serialized = serializeErrorForLog(error);

  assert.equal(serialized.name, "Error");
  assert.match(serialized.message, /connection validation failed/);
  assert.ok(serialized.stack);
  assert.equal(serialized.cause?.message.includes("super-secret-token"), false);
  assert.equal(JSON.stringify(serialized).includes("super-secret-token"), false);
});

test("redacts credential-like values embedded in error text", () => {
  const value = sanitizeLogText(
    "request failed: https://user:password@example.com/path?access_token=secret-value"
  );
  assert.equal(value.includes("password@example.com"), false);
  assert.equal(value.includes("secret-value"), false);
});

test("bounds error cause traversal and long messages", () => {
  const root = new Error("root");
  const level4 = new Error("level4", { cause: root });
  const level3 = new Error("level3", { cause: level4 });
  const level2 = new Error("level2", { cause: level3 });
  const level1 = new Error("level1", { cause: level2 });
  const serialized = serializeErrorForLog(level1);
  assert.equal(serialized.cause?.cause?.cause?.cause?.message, "[CAUSE_DEPTH_LIMIT]");
  assert.ok(sanitizeLogText("x".repeat(5_000)).length < 4_100);
});
