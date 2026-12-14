import assert from "node:assert/strict";
import test from "node:test";
import type { TenantContext } from "../packages/core/dist/index.js";
import type { FileService } from "../apps/web/src/modules/files/file-service.js";
import {
  TrademarkToolExecutionEngine
} from "../apps/web/src/modules/tools/execution/trademark-tool-execution-engine.js";
import {
  ToolExecutionServiceError
} from "../apps/web/src/modules/tools/execution/tool-execution-errors.js";
import type {
  RestToolExecutionInput,
  ToolExecutionEngine
} from "../apps/web/src/modules/tools/execution/execution-types.js";
import type { TrademarkImportAdapter } from "../adapters/trademark/dist/index.js";
import {
  ToolRegistryValidationError,
  validateToolDefinition
} from "../apps/web/src/modules/tools/registry/tool-registry-contracts.js";

const context = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  issuer: "https://issuer.example",
  platformSubject: "subject",
  scopes: ["tools:call"],
  requestId: "ext01-test",
  expiresAt: Date.now() + 60_000
} as TenantContext;

const input = {
  context,
  plan: {
    adapter: "trademark_import",
    trademark: {
      agencyId: "agency-1",
      upstreamUserId: "warehouse-user"
    },
    method: "POST",
    pathTemplate: "/warehouse/warehouse/batchImport",
    contentType: "application/json",
    confirmationRequired: true,
    idempotencyEnabled: false,
    responseMapping: { bodyFormat: "auto", path: null, sensitiveFields: [] }
  },
  connection: {
    id: "33333333-3333-4333-8333-333333333333",
    baseUrl: "https://warehouse.example",
    authType: "custom",
    fallbackPolicy: "user_only",
    timeoutMs: 10_000,
    status: "active"
  },
  arguments: {
    fileId: "44444444-4444-4444-8444-444444444444",
    importType: "中圆商标"
  },
  auth: { headers: { token: "must-not-be-returned" } }
} as unknown as RestToolExecutionInput;

function validTrademarkDefinition() {
  return {
    namespace: "trademark",
    internalName: "importTrademarkExcel",
    externalName: "import_excel",
    description: "将已上传的商标文件提交给商标仓库导入。",
    riskLevel: "high",
    connectionId: "33333333-3333-4333-8333-333333333333",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "已上传文件 ID" },
        importType: { type: "string", minLength: 1, maxLength: 100 }
      },
      required: ["fileId", "importType"],
      additionalProperties: false
    },
    executionConfig: {
      adapter: "trademark_import",
      method: "POST",
      path: "/warehouse/warehouse/batchImport",
      agencyId: "agency-1",
      upstreamUserId: "warehouse-user"
    },
    responseMapping: null,
    confirmationPolicy: { required: true },
    idempotencyPolicy: { enabled: false }
  };
}

test("registry accepts only the explicit tenant trademark adapter contract", () => {
  const definition = validateToolDefinition(validTrademarkDefinition());
  assert.equal(definition.executionConfig.adapter, "trademark_import");
  assert.equal(definition.riskLevel, "high");
});

test("registry rejects trademark adapter identity when it is missing or attached to another tool", () => {
  const missingIdentity = validTrademarkDefinition();
  delete (missingIdentity.executionConfig as Record<string, unknown>).agencyId;
  assert.throws(() => validateToolDefinition(missingIdentity),
    (error: unknown) => error instanceof ToolRegistryValidationError &&
      error.code === "TOOL_EXECUTION_CONFIG_INVALID_TRADEMARK_ADAPTER");

  const mismatchedName = validTrademarkDefinition();
  mismatchedName.externalName = "import_other";
  assert.throws(() => validateToolDefinition(mismatchedName),
    (error: unknown) => error instanceof ToolRegistryValidationError &&
      error.code === "TOOL_TRADEMARK_ADAPTER_NAME_MISMATCH");
});

test("registry requires a connection, high risk, one-time confirmation and no idempotency promise", () => {
  const noConnection = validTrademarkDefinition();
  noConnection.connectionId = null;
  assert.throws(() => validateToolDefinition(noConnection),
    (error: unknown) => error instanceof ToolRegistryValidationError &&
      error.code === "TOOL_TRADEMARK_CONNECTION_REQUIRED");

  const lowRisk = validTrademarkDefinition();
  lowRisk.riskLevel = "low";
  assert.throws(() => validateToolDefinition(lowRisk),
    (error: unknown) => error instanceof ToolRegistryValidationError &&
      error.code === "TOOL_TRADEMARK_POLICY_INVALID");

  const noConfirmation = validTrademarkDefinition();
  noConfirmation.confirmationPolicy = { required: false };
  assert.throws(() => validateToolDefinition(noConfirmation),
    (error: unknown) => error instanceof ToolRegistryValidationError &&
      error.code === "TOOL_TRADEMARK_POLICY_INVALID");

  const idempotent = validTrademarkDefinition();
  idempotent.idempotencyPolicy = { enabled: true };
  assert.throws(() => validateToolDefinition(idempotent),
    (error: unknown) => error instanceof ToolRegistryValidationError &&
      error.code === "TOOL_TRADEMARK_POLICY_INVALID");
});

test("SaaS engine reads the tenant file and injects only trusted connection and adapter identity", async () => {
  let captured: Record<string, unknown> | undefined;
  let reads = 0;
  const files = {
    readForContext: async (_context: TenantContext, fileId: string) => {
      reads += 1;
      assert.equal(fileId, input.arguments.fileId);
      return {
        file: { originalName: "导入商标.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sizeBytes: 11 },
        bytes: Buffer.from("excel-bytes")
      };
    }
  } as unknown as FileService;
  const adapter = {
    importExcel: async (value: Record<string, unknown>) => {
      captured = value;
      return { status: 200, body: '{"success":true,"message":"imported"}' };
    }
  } as unknown as TrademarkImportAdapter;
  const rest: ToolExecutionEngine = { execute: async () => ({ output: "rest", isError: false }) };
  const engine = new TrademarkToolExecutionEngine(rest, adapter, async () => files);

  const result = await engine.execute(input);
  assert.equal(reads, 1);
  assert.equal(captured?.userId, "warehouse-user");
  assert.equal(captured?.agencyId, "agency-1");
  assert.equal(captured?.baseUrl, "https://warehouse.example");
  assert.equal(captured?.fileName, "导入商标.xlsx");
  assert.equal(Buffer.from(captured?.bytes as Uint8Array).toString(), "excel-bytes");
  assert.equal(result.isError, false);
  assert.match(String(result.output), /"success":true/);
  assert.doesNotMatch(String(result.output), /must-not-be-returned/);
});

test("SaaS engine fails closed before file access when no resolved credential exists", async () => {
  let reads = 0;
  const files = {
    readForContext: async () => { reads += 1; throw new Error("must not read"); }
  } as unknown as FileService;
  const adapter = { importExcel: async () => ({ status: 200, body: "" }) } as unknown as TrademarkImportAdapter;
  const engine = new TrademarkToolExecutionEngine(
    { execute: async () => ({ output: "rest", isError: false }) },
    adapter,
    async () => files
  );
  const { auth: _auth, ...withoutAuth } = input;
  await assert.rejects(() => engine.execute(withoutAuth as RestToolExecutionInput),
    (error: unknown) => error instanceof ToolExecutionServiceError && error.code === "AUTHENTICATION_REQUIRED");
  assert.equal(reads, 0);
});

test("SaaS engine delegates non-trademark tools to the existing REST engine", async () => {
  let delegated = 0;
  const rest: ToolExecutionEngine = {
    execute: async () => { delegated += 1; return { output: "rest", isError: false }; }
  };
  const engine = new TrademarkToolExecutionEngine(
    rest,
    { importExcel: async () => ({ status: 200, body: "" }) } as unknown as TrademarkImportAdapter,
    async () => { throw new Error("file storage should remain lazy"); }
  );
  const result = await engine.execute({
    ...input,
    plan: { ...input.plan, adapter: "rest", trademark: undefined }
  } as RestToolExecutionInput);
  assert.equal(delegated, 1);
  assert.equal(result.output, "rest");
});
