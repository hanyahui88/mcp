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
import { createExecutionPlan } from "../apps/web/src/modules/tools/execution/rest-request-builder.js";
import type {
  RestToolExecutionInput,
  ToolExecutionEngine
} from "../apps/web/src/modules/tools/execution/execution-types.js";
import type { TrademarkImportAdapter } from "../adapters/trademark/dist/index.js";
import { buildCredentialAuthContext } from "../apps/web/src/modules/credentials/connector-credential-validator.js";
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
    versionId: "66666666-6666-4666-8666-666666666666",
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
    fallbackPolicy: "user_then_tenant_shared",
    timeoutMs: 10_000,
    status: "active"
  },
  arguments: {
    fileId: "44444444-4444-4444-8444-444444444444",
    importType: "中圆商标"
  },
  auth: { headers: { token: "must-not-be-returned" } },
  credentialMetadata: { credentialId: "77777777-7777-4777-8777-777777777777", scope: "tenant_shared" }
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
        fileId: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$", description: "已上传文件 ID" },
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

test("custom credential resolver accepts the legacy token header without exposing it to tool input", () => {
  const auth = buildCredentialAuthContext("custom", Buffer.from('{"token":"warehouse-secret"}'));
  assert.deepEqual(auth.headers, { token: "warehouse-secret" });
  assert.throws(() => buildCredentialAuthContext("custom", Buffer.from('{"host":"attacker.example"}')));
});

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

test("execution plan preserves the trusted trademark adapter configuration", () => {
  const definition = validTrademarkDefinition();
  const plan = createExecutionPlan({
    toolId: "55555555-5555-4555-8555-555555555555",
    versionId: "66666666-6666-4666-8666-666666666666",
    version: 1,
    namespace: "trademark",
    externalName: "import_excel",
    description: "import",
    riskLevel: "high",
    status: "published",
    connectionId: "33333333-3333-4333-8333-333333333333",
    inputSchema: definition.inputSchema,
    executionConfig: definition.executionConfig,
    responseMapping: null,
    confirmationPolicy: { required: true },
    idempotencyPolicy: { enabled: false }
  });
  assert.equal(plan.adapter, "trademark_import");
  assert.equal(plan.versionId, "66666666-6666-4666-8666-666666666666");
  assert.equal(plan.trademark?.agencyId, "agency-1");
  assert.equal(plan.trademark?.upstreamUserId, "warehouse-user");
  assert.equal(plan.pathTemplate, "/warehouse/warehouse/batchImport");
  assert.equal(plan.confirmationRequired, true);
  assert.equal(plan.idempotencyEnabled, false);
});

test("registry requires a connection, high risk and one-time confirmation", () => {
  const noConnection = { ...validTrademarkDefinition(), connectionId: null };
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
  const unsupportedMapping = {
    ...validTrademarkDefinition(),
    responseMapping: { bodyFormat: "json", path: ["data"], sensitiveFields: [] }
  };
  assert.throws(() => validateToolDefinition(unsupportedMapping),
    (error: unknown) => error instanceof ToolRegistryValidationError &&
      error.code === "TOOL_TRADEMARK_RESPONSE_MAPPING_INVALID");
});

test("SaaS engine reads the tenant file and injects only trusted connection and adapter identity", async () => {
  let captured: Record<string, unknown> | undefined;
  const idempotencyKeys: string[] = [];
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
      idempotencyKeys.push(String(value.idempotencyKey));
      return { status: 200, body: '{"success":true,"message":"imported"}' };
    }
  } as unknown as TrademarkImportAdapter;
  const rest: ToolExecutionEngine = { execute: async () => ({ output: "rest", isError: false }) };
  const engine = new TrademarkToolExecutionEngine(rest, adapter, async () => files);

  const result = await engine.execute(input);
  await engine.execute(input);
  assert.equal(reads, 2);
  assert.equal(idempotencyKeys[0], idempotencyKeys[1]);
  assert.equal(captured?.userId, "warehouse-user");
  assert.equal(captured?.agencyId, "agency-1");
  assert.match(String(captured?.idempotencyKey), /^[a-f0-9]{64}$/);
  assert.equal(captured?.baseUrl, "https://warehouse.example");
  assert.equal(captured?.fileName, "导入商标.xlsx");
  assert.equal(Buffer.from(captured?.bytes as Uint8Array).toString(), "excel-bytes");
  assert.equal(result.isError, false);
  assert.match(String(result.output), /"success":true/);
  assert.doesNotMatch(String(result.output), /must-not-be-returned/);
});

test("SaaS engine requires the legacy custom token Header", async () => {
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
  await assert.rejects(() => engine.execute({
    ...input,
    connection: { ...input.connection, authType: "bearer" }
  }),
  (error: unknown) => error instanceof ToolExecutionServiceError &&
    error.code === "TRADEMARK_CONNECTION_AUTH_TYPE_INVALID");
  await assert.rejects(() => engine.execute({
    ...input,
    auth: { headers: { authorization: "Bearer wrong-contract" } }
  }),
  (error: unknown) => error instanceof ToolExecutionServiceError &&
    error.code === "TRADEMARK_CONNECTION_AUTH_TYPE_INVALID");
  assert.equal(reads, 0);
});

test("SaaS engine rejects connections that cannot resolve a tenant-shared credential", async () => {
  const files = {
    readForContext: async () => { throw new Error("must not read"); }
  } as unknown as FileService;
  const adapter = { importExcel: async () => ({ status: 200, body: "" }) } as unknown as TrademarkImportAdapter;
  const engine = new TrademarkToolExecutionEngine(
    { execute: async () => ({ output: "rest", isError: false }) },
    adapter,
    async () => files
  );
  await assert.rejects(() => engine.execute({
    ...input,
    connection: { ...input.connection, fallbackPolicy: "user_only" }
  }),
  (error: unknown) => error instanceof ToolExecutionServiceError &&
    error.code === "TRADEMARK_CONNECTION_CREDENTIAL_POLICY_INVALID");
});

test("SaaS engine rejects personal credentials until per-user warehouse identity mapping exists", async () => {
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
  await assert.rejects(() => engine.execute({
    ...input,
    credentialMetadata: { credentialId: "77777777-7777-4777-8777-777777777777", scope: "personal" }
  }),
  (error: unknown) => error instanceof ToolExecutionServiceError &&
    error.code === "TRADEMARK_CREDENTIAL_SCOPE_UNSUPPORTED");
  assert.equal(reads, 0);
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
