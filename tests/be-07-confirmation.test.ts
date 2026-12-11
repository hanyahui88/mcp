import assert from "node:assert/strict";
import { test } from "node:test";
import { ToolConfirmationRequestSchema, ToolExecutionCommandSchema } from "../packages/contracts/src/tool-execution.js";
import { ToolConfirmationRepository } from "../packages/database/src/repositories/tool-confirmation-repository.js";
import type { TenantTransaction } from "../packages/database/src/tenant-context.js";

const tenantId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const tokenHash = "a".repeat(64);

test("BE-07 confirmation request is a strict user-review challenge, never an approval", () => {
  const valid = { toolName: "crm.delete_customer", arguments: { customerId: "C-1" } };
  assert.equal(ToolConfirmationRequestSchema.safeParse(valid).success, true);
  assert.equal(ToolConfirmationRequestSchema.safeParse({ ...valid, confirmed: true }).success, false);
  assert.equal(ToolConfirmationRequestSchema.safeParse({ ...valid, confirmationToken: "forged-token" }).success, false);
  assert.equal(ToolConfirmationRequestSchema.safeParse({
    toolName: valid.toolName, arguments: { customerId: "C-1", nested: { tenantId: "other" } }
  }).success, false);
});

test("BE-07 execution accepts only the opaque confirmation token field, not a boolean", () => {
  const base = { toolName: "crm.delete_customer", arguments: { customerId: "C-1" } };
  assert.equal(ToolExecutionCommandSchema.safeParse({ ...base, confirmationToken: "A".repeat(43) }).success, true);
  assert.equal(ToolExecutionCommandSchema.safeParse({ ...base, confirmed: true }).success, false);
});

test("BE-07 confirmation repository locks and consumes a token exactly once", async () => {
  const row = {
    id: "00000000-0000-4000-8000-000000000010",
    tenantId,
    userId,
    toolId: "00000000-0000-4000-8000-000000000020",
    toolVersionId: "00000000-0000-4000-8000-000000000030",
    toolName: "crm.delete_customer",
    argumentsHash: "b".repeat(64),
    tokenHash,
    status: "issued",
    expiresAt: new Date(Date.now() + 60_000),
    approvedAt: new Date(),
    consumedAt: null,
    createdAt: new Date()
  };
  let lockMode = "";
  const transaction = {
    select: () => ({
      from: () => ({
        where: () => ({
          for: (mode: string) => ({
            limit: async () => {
              lockMode = mode;
              return row.status === "issued" && row.userId === userId ? [row] : [];
            }
          })
        })
      })
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            if (row.status !== "issued") return [];
            Object.assign(row, values);
            return [row];
          }
        })
      })
    })
  };
  const repository = new ToolConfirmationRepository(transaction as unknown as TenantTransaction, tenantId);
  const [locked] = await repository.lockIssuedToken(tokenHash, userId);
  assert.equal(lockMode, "update");
  assert.ok(locked);
  const binding = {
    id: row.id, userId, tokenHash, toolId: row.toolId,
    toolVersionId: row.toolVersionId, argumentsHash: row.argumentsHash
  };
  const [first] = await repository.consume(binding);
  assert.equal(first?.status, "consumed");
  const second = await repository.consume(binding);
  assert.equal(second.length, 0);
});
