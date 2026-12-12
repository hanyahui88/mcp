import assert from "node:assert/strict";
import { test } from "node:test";
import { ToolExecutionService } from "../apps/web/src/modules/tools/execution/tool-execution-service.js";
import type { ToolExecutionCandidate } from "../apps/web/src/modules/tools/execution/execution-types.js";
import { validateToolArguments } from "../apps/web/src/modules/tools/execution/tool-argument-validator.js";
import {
  buildRestRequest,
  createExecutionPlan
} from "../apps/web/src/modules/tools/execution/rest-request-builder.js";
import { parseToolReference } from "../apps/web/src/modules/tools/execution/tool-naming.js";
import { ToolExecutionServiceError } from "../apps/web/src/modules/tools/execution/tool-execution-errors.js";
import type { ExecutableConnection, ExecutableTool } from "../apps/web/src/modules/tools/execution/execution-types.js";

const tool = (overrides: Partial<ExecutableTool> = {}): ExecutableTool => ({
  toolId: "00000000-0000-4000-8000-000000000010",
  versionId: "00000000-0000-4000-8000-000000000011",
  version: 1,
  namespace: "crm",
  externalName: "lookup_customer",
  description: "Find a customer",
  riskLevel: "low",
  status: "published",
  connectionId: "00000000-0000-4000-8000-000000000012",
  inputSchema: {
    type: "object",
    properties: {
      customerId: { type: "string", minLength: 1, maxLength: 40 },
      include: { type: "string", enum: ["orders", "tickets"] }
    },
    required: ["customerId"],
    additionalProperties: false
  },
  executionConfig: { method: "GET", path: "/customers/{customerId}" },
  responseMapping: null,
  confirmationPolicy: { required: false },
  idempotencyPolicy: { enabled: false },
  ...overrides
});

const connection = (overrides: Partial<ExecutableConnection> = {}): ExecutableConnection => ({
  id: "00000000-0000-4000-8000-000000000012",
  baseUrl: "https://crm.example.test/api",
  authType: "bearer",
  fallbackPolicy: "user_then_tenant_shared",
  timeoutMs: 5000,
  status: "active",
  ...overrides
});

const isCode = (code: string) => (error: unknown) =>
  error instanceof ToolExecutionServiceError && error.code === code;

test("BE-07 issues confirmation only after revalidating a high-risk published tool and its arguments", async () => {
  const highRisk = tool({ riskLevel: "high" });
  const candidate: ToolExecutionCandidate = {
    toolId: highRisk.toolId,
    namespace: highRisk.namespace,
    externalName: highRisk.externalName,
    description: highRisk.description,
    riskLevel: highRisk.riskLevel,
    status: "published",
    connectionId: highRisk.connectionId,
    version: {
      versionId: highRisk.versionId,
      version: highRisk.version,
      inputSchema: highRisk.inputSchema,
      executionConfig: highRisk.executionConfig,
      responseMapping: highRisk.responseMapping,
      confirmationPolicy: highRisk.confirmationPolicy,
      idempotencyPolicy: highRisk.idempotencyPolicy
    },
    connection: connection()
  };
  const issued: unknown[] = [];
  const service = new ToolExecutionService({
    authorizer: { assertExecutionAllowed: async () => undefined },
    catalog: { loadTarget: async () => candidate },
    credentials: { withResolvedCredentialForContext: async () => { throw new Error("not used"); } },
    engine: { execute: async () => ({ output: "unused" }) },
    confirmation: { verify: async () => false },
    confirmationIssuer: {
      issue: async (request) => {
        issued.push(request);
        return { confirmationId: "confirmation-1", expiresAt: new Date(Date.now() + 300_000) };
      }
    },
    audit: { write: async () => undefined }
  });
  const context = {
    tenantId: "00000000-0000-4000-8000-000000000001",
    userId: "00000000-0000-4000-8000-000000000002",
    issuer: "https://issuer.example.test",
    platformSubject: "subject",
    scopes: [],
    requestId: "be07-confirmation",
    expiresAt: Date.now() + 60_000
  };
  const grant = await service.requestConfirmation(context, {
    toolName: "crm.lookup_customer",
    arguments: { customerId: "c-1" }
  });
  assert.equal(grant.confirmationId, "confirmation-1");
  assert.equal(issued.length, 1);
  assert.deepEqual((issued[0] as { arguments: Record<string, unknown> }).arguments, { customerId: "c-1" });

  await assert.rejects(service.requestConfirmation(context, {
    toolName: "crm.lookup_customer",
    arguments: { customerId: "" }
  }), isCode("TOOL_ARGUMENTS_INVALID"));

  const lowRiskService = new ToolExecutionService({
    authorizer: { assertExecutionAllowed: async () => undefined },
    catalog: { loadTarget: async () => ({ ...candidate, riskLevel: "low" }) },
    credentials: { withResolvedCredentialForContext: async () => { throw new Error("not used"); } },
    engine: { execute: async () => ({ output: "unused" }) },
    confirmation: { verify: async () => false },
    confirmationIssuer: {
      issue: async () => ({ confirmationId: "unexpected", expiresAt: new Date() })
    },
    audit: { write: async () => undefined }
  });
  await assert.rejects(lowRiskService.requestConfirmation(context, {
    toolName: "crm.lookup_customer",
    arguments: { customerId: "c-1" }
  }), isCode("CONFIRMATION_NOT_REQUIRED"));
});

test("BE-07 parses namespace-qualified tool names without accepting unsafe forms", () => {
  assert.deepEqual(parseToolReference("crm.lookup_customer"), {
    namespace: "crm", externalName: "lookup_customer"
  });
  assert.deepEqual(parseToolReference("crm.lookup.customer"), {
    namespace: "crm", externalName: "lookup.customer"
  });
  for (const invalid of ["lookup_customer", "CRM.lookup", ".lookup", "crm.", "crm..lookup", "crm.a b"]) {
    assert.throws(() => parseToolReference(invalid), isCode("TOOL_NAME_INVALID"), invalid);
  }
});

test("BE-07 validates arguments against the published Tool Schema snapshot", () => {
  validateToolArguments(tool().inputSchema, { customerId: "c-1", include: "orders" });
  assert.throws(() => validateToolArguments(tool().inputSchema, {}),
    isCode("TOOL_ARGUMENTS_INVALID"));
  assert.throws(() => validateToolArguments(tool().inputSchema, { customerId: 42 }),
    isCode("TOOL_ARGUMENTS_INVALID"));
  assert.throws(() => validateToolArguments(tool().inputSchema, { customerId: "c-1", extra: "x" }),
    isCode("TOOL_ARGUMENTS_INVALID"));
  assert.throws(() => validateToolArguments(tool().inputSchema, { customerId: "c-1", include: "other" }),
    isCode("TOOL_ARGUMENTS_INVALID"));
  assert.throws(() => validateToolArguments(tool().inputSchema, { customerId: "" }),
    isCode("TOOL_ARGUMENTS_INVALID"));
});

test("BE-07 validates nested objects, arrays, bounds and patterns", () => {
  const schema = {
    type: "object",
    properties: {
      filter: {
        type: "object",
        properties: { tags: { type: "array", minItems: 1, maxItems: 2, items: { type: "string" } } },
        required: ["tags"],
        additionalProperties: false
      },
      limit: { type: "integer", minimum: 1, maximum: 50 },
      code: { type: "string", pattern: "^[A-Z]{2}$" }
    },
    required: ["filter"],
    additionalProperties: false
  };
  validateToolArguments(schema, { filter: { tags: ["a"] }, limit: 10, code: "AB" });
  assert.throws(() => validateToolArguments(schema, { filter: { tags: [] } }), isCode("TOOL_ARGUMENTS_INVALID"));
  assert.throws(() => validateToolArguments(schema, { filter: { tags: ["a", "b", "c"] } }), isCode("TOOL_ARGUMENTS_INVALID"));
  assert.throws(() => validateToolArguments(schema, { filter: { tags: ["a"] }, limit: 1.5 }), isCode("TOOL_ARGUMENTS_INVALID"));
  assert.throws(() => validateToolArguments(schema, { filter: { tags: ["a"] }, limit: 0 }), isCode("TOOL_ARGUMENTS_INVALID"));
  assert.throws(() => validateToolArguments(schema, { filter: { tags: ["a"] }, code: "abc" }), isCode("TOOL_ARGUMENTS_INVALID"));
});

test("BE-07 derives execution policy from the published snapshot", () => {
  const plan = createExecutionPlan(tool());
  assert.equal(plan.method, "GET");
  assert.equal(plan.pathTemplate, "/customers/{customerId}");
  assert.equal(plan.contentType, "application/json");
  assert.equal(plan.confirmationRequired, false);
  assert.equal(plan.idempotencyEnabled, false);

  assert.equal(createExecutionPlan(tool({ riskLevel: "high" })).confirmationRequired, true);
  assert.equal(createExecutionPlan(tool({ confirmationPolicy: { required: true } })).confirmationRequired, true);
  assert.equal(createExecutionPlan(tool({ idempotencyPolicy: { enabled: true } })).idempotencyEnabled, true);
  assert.throws(() => createExecutionPlan(tool({ executionConfig: { method: "TRACE", path: "/x" } })),
    isCode("TOOL_EXECUTION_CONFIG_INVALID"));
  assert.throws(() => createExecutionPlan(tool({ executionConfig: { method: "GET", path: "https://evil.test" } })),
    isCode("TOOL_EXECUTION_CONFIG_INVALID"));
});

test("BE-07 builds GET requests with encoded path parameters and remaining query values", () => {
  const request = buildRestRequest({
    plan: createExecutionPlan(tool()),
    connection: connection(),
    arguments: { customerId: "a b", include: "orders" }
  });
  assert.equal(request.baseUrl, "https://crm.example.test/api");
  assert.equal(request.path, "/customers/a%20b");
  assert.deepEqual(request.query, { include: "orders" });
  assert.equal(request.method, "GET");
  assert.equal(request.timeoutMs, 5000);
  assert.equal(request.headers, undefined);
  assert.throws(() => buildRestRequest({
    plan: createExecutionPlan(tool()), connection: connection(),
    arguments: { customerId: "a/b" }
  }), isCode("TOOL_ARGUMENTS_INVALID"));
});

test("BE-07 builds write requests as JSON, form bodies or query values", () => {
  const post = buildRestRequest({
    plan: createExecutionPlan(tool({
      executionConfig: { method: "POST", path: "/customers", timeoutMs: 2000, maxResponseBytes: 2048 }
    })),
    connection: connection({ timeoutMs: 5000 }),
    arguments: { name: "Ada", active: true },
    idempotencyKey: "idem-1"
  });
  assert.equal(post.method, "POST");
  assert.deepEqual(JSON.parse(String(post.body)), { name: "Ada", active: true });
  assert.equal(post.headers?.["content-type"], "application/json");
  assert.equal(post.timeoutMs, 2000);
  assert.equal(post.maxResponseBytes, 2048);

  const form = buildRestRequest({
    plan: createExecutionPlan(tool({
      executionConfig: { method: "POST", path: "/customers", contentType: "application/x-www-form-urlencoded" }
    })),
    connection: connection(),
    arguments: { name: "Ada Lovelace", tag: ["a", "b"] }
  });
  assert.equal(form.headers?.["content-type"], "application/x-www-form-urlencoded");
  assert.equal(String(form.body), "name=Ada+Lovelace&tag=a&tag=b");

  const del = buildRestRequest({
    plan: createExecutionPlan(tool({ executionConfig: { method: "DELETE", path: "/customers/{customerId}" } })),
    connection: connection(),
    arguments: { customerId: "c-1", reason: "duplicate" }
  });
  assert.equal(del.method, "DELETE");
  assert.deepEqual(del.query, { reason: "duplicate" });
  assert.equal(del.body, undefined);
});

test("BE-07 forwards idempotency keys only for write operations with an enabled policy", () => {
  const enabled = tool({ idempotencyPolicy: { enabled: true }, executionConfig: { method: "PUT", path: "/x" } });
  assert.throws(() => buildRestRequest({
    plan: createExecutionPlan(enabled), connection: connection(), arguments: {}
  }), isCode("IDEMPOTENCY_KEY_REQUIRED"));
  const request = buildRestRequest({
    plan: createExecutionPlan(enabled), connection: connection(), arguments: {}, idempotencyKey: "key-1"
  });
  assert.equal(request.headers?.["idempotency-key"], "key-1");

  const disabled = buildRestRequest({
    plan: createExecutionPlan(tool()), connection: connection(),
    arguments: { customerId: "c-1" }, idempotencyKey: "ignored"
  });
  assert.equal(disabled.headers, undefined);
});
// ---- REST 执行引擎 ----

import type { Connector, ConnectorResponse, TenantContext } from "@mcp/core";
import { ConnectorError } from "../adapters/rest/dist/index.js";
import { RestToolExecutionEngine } from "../apps/web/src/modules/tools/execution/rest-tool-execution-engine.js";
import { sanitizeToolOutput } from "../apps/web/src/modules/tools/execution/result-sanitizer.js";

const context = (): TenantContext => ({
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  issuer: "https://issuer.example.test",
  platformSubject: "subject",
  scopes: [],
  requestId: "request-1",
  expiresAt: Date.now() + 60_000
});

const upstream = (status: number, body: string, contentType = "application/json"): ConnectorResponse => ({
  url: "https://crm.example.test/api/customers/c-1",
  status,
  statusText: status >= 400 ? "Error" : "OK",
  headers: { "content-type": contentType },
  body: Buffer.from(body)
});

const connectorReturning = (response: ConnectorResponse, calls: Array<Record<string, unknown>> = []): Connector => ({
  request: async (tenantContext, request, auth) => {
    calls.push({ tenantContext, request, auth });
    return response;
  }
});

const executeTool = (connector: Connector, plan = createExecutionPlan(tool({ executionConfig: {
  method: "GET", path: "/customers/{customerId}"
} })), args: Record<string, unknown> = { customerId: "c-1" }) =>
  new RestToolExecutionEngine(connector).execute({
    context: context(), plan, connection: connection(), arguments: args
  });

test("BE-07 passes credentials outside model-visible headers and sanitizes JSON results", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const result = await new RestToolExecutionEngine(connectorReturning(upstream(200, JSON.stringify({
    data: { name: "Acme", access_token: "top-secret" }
  })), calls)).execute({
    context: context(),
    plan: createExecutionPlan(tool()),
    connection: connection(),
    arguments: { customerId: "c-1" },
    auth: { headers: { authorization: "Bearer top-secret" } }
  });
  assert.deepEqual(result.output, { data: { name: "Acme", access_token: "[REDACTED]" } });
  assert.equal(result.isError, false);
  const request = calls[0]?.request as { headers?: Record<string, string> };
  assert.equal(request.headers, undefined);
  assert.deepEqual(calls[0]?.auth, { headers: { authorization: "Bearer top-secret" } });
});

test("BE-07 applies response mapping path and extra sensitive fields", async () => {
  const result = await executeTool(connectorReturning(upstream(200, JSON.stringify({
    data: { name: "Acme", id: 7 }
  }))), createExecutionPlan(tool({ responseMapping: { path: "data", sensitiveFields: ["name"] } })));
  assert.deepEqual(result.output, { name: "[REDACTED]", id: 7 });
});

test("BE-07 returns plain text and rejects malformed JSON when JSON is configured", async () => {
  const text = await executeTool(connectorReturning(upstream(200, "hello", "text/plain")));
  assert.equal(text.output, "hello");
  await assert.rejects(
    executeTool(connectorReturning(upstream(200, "not-json"))),
    isCode("UPSTREAM_RESPONSE_INVALID")
  );
});

test("BE-07 maps upstream authentication, authorization, rate limit and server errors", async () => {
  const cases: Array<[number, string]> = [
    [401, "UPSTREAM_AUTHENTICATION_REQUIRED"],
    [403, "UPSTREAM_AUTHORIZATION_DENIED"],
    [404, "UPSTREAM_REQUEST_REJECTED"],
    [429, "UPSTREAM_RATE_LIMITED"],
    [500, "UPSTREAM_ERROR"]
  ];
  for (const [status, code] of cases) {
    await assert.rejects(
      executeTool(connectorReturning(upstream(status, JSON.stringify({ token: "leaked" })))),
      (error: unknown) => error instanceof ToolExecutionServiceError && error.code === code &&
        !error.message.includes("leaked"),
      `status ${status}`
    );
  }
});

test("BE-07 maps Connector failures without leaking request details", async () => {
  const failing = (code: string): Connector => ({
    request: async () => { throw new ConnectorError(code, "connector failure"); }
  });
  const expectations: Array<[string, string]> = [
    ["TIMEOUT", "UPSTREAM_TIMEOUT"],
    ["RATE_LIMITED", "RATE_LIMITED"],
    ["RESPONSE_TOO_LARGE", "RESPONSE_TOO_LARGE"],
    ["SSRF_BLOCKED", "SSRF_BLOCKED"],
    ["UPSTREAM_ERROR", "UPSTREAM_ERROR"]
  ];
  for (const [connectorCode, expected] of expectations) {
    await assert.rejects(executeTool(failing(connectorCode)), isCode(expected), connectorCode);
  }
});

test("BE-07 sanitizes nested output and protects against prototype keys", () => {
  assert.deepEqual(sanitizeToolOutput({
    nested: [{ password: "x", keep: 1 }], apiKey: "x", safe: true
  }), { nested: [{ password: "[REDACTED]", keep: 1 }], apiKey: "[REDACTED]", safe: true });
  assert.deepEqual(sanitizeToolOutput(JSON.parse('{"__proto__":{"polluted":true},"ok":1}')), { ok: 1 });
});

// ---- 统一 ToolExecutionService ----

import { ToolExecutionService } from "../apps/web/src/modules/tools/execution/tool-execution-service.js";
import { DenyAllConfirmationVerifier } from "../apps/web/src/modules/tools/execution/confirmation-verifier.js";
import { CredentialResolutionError } from "../apps/web/src/modules/credentials/credential-resolver.js";
import type {
  ToolExecutionAuditEvent,
  ToolExecutionAuthorizer,
  ToolExecutionCandidate,
  ToolExecutionCatalog,
  ToolExecutionEngine,
  ToolConfirmationVerifier,
  ToolCredentialResolver
} from "../apps/web/src/modules/tools/execution/execution-types.js";

const candidate = (overrides: Partial<ToolExecutionCandidate> = {}): ToolExecutionCandidate => {
  const snapshot = tool();
  return {
    toolId: snapshot.toolId,
    namespace: snapshot.namespace,
    externalName: snapshot.externalName,
    description: snapshot.description,
    riskLevel: snapshot.riskLevel,
    status: "published",
    connectionId: snapshot.connectionId,
    version: {
      versionId: snapshot.versionId,
      version: snapshot.version,
      inputSchema: snapshot.inputSchema,
      executionConfig: snapshot.executionConfig,
      responseMapping: snapshot.responseMapping,
      confirmationPolicy: snapshot.confirmationPolicy,
      idempotencyPolicy: snapshot.idempotencyPolicy
    },
    connection: connection(),
    ...overrides
  };
};

interface Harness {
  service: ToolExecutionService;
  engineCalls: Array<Record<string, unknown>>;
  audit: ToolExecutionAuditEvent[];
  credentialCalls: { count: number };
}

const harness = (options: {
  target?: ToolExecutionCandidate | null;
  authorizationError?: Error;
  credentialError?: Error;
  confirmation?: ToolConfirmationVerifier;
  credentialAuth?: { headers: Record<string, string> };
  auditError?: Error;
} = {}): Harness => {
  const engineCalls: Array<Record<string, unknown>> = [];
  const audit: ToolExecutionAuditEvent[] = [];
  const credentialCalls = { count: 0 };
  const authorizer: ToolExecutionAuthorizer = {
    assertExecutionAllowed: async () => { if (options.authorizationError) throw options.authorizationError; }
  };
  const catalog: ToolExecutionCatalog = { loadTarget: async () => options.target === undefined ? candidate() : options.target };
  const credentials: ToolCredentialResolver = {
    withResolvedCredentialForContext: async (_ctx, _id, _authType, callback) => {
      credentialCalls.count += 1;
      if (options.credentialError) throw options.credentialError;
      return callback(options.credentialAuth ?? { headers: { authorization: "Bearer secret" } },
        { credentialId: "credential-1", scope: "personal" });
    }
  };
  const engine: ToolExecutionEngine = {
    execute: async (input) => {
      engineCalls.push(input as unknown as Record<string, unknown>);
      return { output: { ok: true }, isError: false };
    }
  };
  const service = new ToolExecutionService({
    authorizer,
    catalog,
    credentials,
    engine,
    confirmation: options.confirmation ?? new DenyAllConfirmationVerifier(),
    audit: { write: async (event) => { if (options.auditError) throw options.auditError; audit.push(event); } },
    onAuditError: () => undefined
  });
  return { service, engineCalls, audit, credentialCalls };
};

const command = (overrides: Record<string, unknown> = {}) => ({
  toolName: "crm.lookup_customer",
  arguments: { customerId: "c-1" },
  ...overrides
});

test("BE-07 executes a published tool through the unified service and audits success", async () => {
  const h = harness();
  const result = await h.service.execute(context(), command());
  assert.deepEqual(result, { output: { ok: true }, isError: false });
  assert.equal(h.engineCalls.length, 1);
  const call = h.engineCalls[0] as { context: TenantContext; arguments: Record<string, unknown> };
  assert.deepEqual(call.arguments, { customerId: "c-1" });
  assert.equal(h.credentialCalls.count, 1);
  assert.equal(h.audit.length, 1);
  assert.equal(h.audit[0].outcome, "success");
  assert.equal(h.audit[0].toolId, tool().toolId);
  assert.equal(h.audit[0].toolVersion, 1);
  assert.equal(h.audit[0].confirmationStatus, "not_required");
  assert.equal(JSON.stringify(h.audit[0]).includes("c-1"), false);
});

test("BE-07 rechecks tenant membership before every execution", async () => {
  const h = harness({ authorizationError: new ToolExecutionServiceError("TENANT_MEMBERSHIP_REQUIRED", 403, "denied") });
  await assert.rejects(h.service.execute(context(), command()), isCode("TENANT_MEMBERSHIP_REQUIRED"));
  assert.equal(h.engineCalls.length, 0);
  assert.equal(h.audit[0].outcome, "denied");
});

test("BE-07 hides drafts and rejects disabled or unpublished tools", async () => {
  await assert.rejects(harness({ target: null }).service.execute(context(), command()), isCode("TOOL_NOT_FOUND"));
  await assert.rejects(harness({ target: candidate({ status: "draft" }) }).service.execute(context(), command()),
    isCode("TOOL_NOT_FOUND"));
  await assert.rejects(harness({ target: candidate({ version: null }) }).service.execute(context(), command()),
    isCode("TOOL_NOT_FOUND"));
  await assert.rejects(harness({ target: candidate({ status: "disabled" }) }).service.execute(context(), command()),
    isCode("TOOL_DISABLED"));
  await assert.rejects(harness({ target: candidate({ status: "deprecated" }) }).service.execute(context(), command()),
    isCode("TOOL_DISABLED"));
});

test("BE-07 rejects missing, disabled and unbound connections", async () => {
  await assert.rejects(harness({ target: candidate({ connection: null }) }).service.execute(context(), command()),
    isCode("CONNECTION_NOT_FOUND"));
  await assert.rejects(harness({ target: candidate({ connection: connection({ status: "disabled" }) }) })
    .service.execute(context(), command()), isCode("CONNECTION_DISABLED"));
  await assert.rejects(harness({ target: candidate({ connectionId: null, connection: null }) })
    .service.execute(context(), command()), isCode("TOOL_NOT_EXECUTABLE"));
});

test("BE-07 fails closed when a credential cannot be resolved", async () => {
  const h = harness({ credentialError: new CredentialResolutionError("PERSONAL_CREDENTIAL_EXPIRED") });
  await assert.rejects(h.service.execute(context(), command()), isCode("PERSONAL_CREDENTIAL_EXPIRED"));
  assert.equal(h.engineCalls.length, 0);
});

test("BE-07 skips credential resolution for unauthenticated connections", async () => {
  const h = harness({ target: candidate({ connection: connection({ authType: "none" }) }) });
  await h.service.execute(context(), command());
  assert.equal(h.credentialCalls.count, 0);
});

test("BE-07 requires verified confirmation for high-risk tools", async () => {
  const highRisk = candidate({ riskLevel: "high" });
  const denied = harness({ target: highRisk });
  await assert.rejects(denied.service.execute(context(), command()), isCode("CONFIRMATION_REQUIRED"));
  assert.equal(denied.engineCalls.length, 0);
  assert.equal(denied.audit[0].confirmationStatus, "missing");

  const allowed = harness({
    target: highRisk,
    confirmation: {
      verify: async (request) => {
        assert.equal(request.confirmationId, "confirmation-1");
        assert.equal(request.toolId, highRisk.toolId);
        assert.equal(request.versionId, highRisk.version?.versionId);
        return true;
      }
    }
  });
  await allowed.service.execute(context(), command({ confirmationId: "confirmation-1" }));
  assert.equal(allowed.engineCalls.length, 1);
  assert.equal(allowed.audit[0].confirmationStatus, "satisfied");
});

test("BE-07 rejects forged identity, connection and credential arguments", async () => {
  for (const reserved of ["tenantId", "userId", "credentialId", "connectionId", "baseUrl", "authorization"]) {
    const h = harness();
    await assert.rejects(h.service.execute(context(), command({
      arguments: { customerId: "c-1", [reserved]: "forged" }
    })), isCode("VALIDATION_FAILED"), reserved);
    assert.equal(h.engineCalls.length, 0);
  }
});

test("BE-07 rejects malformed names and invalid arguments before touching the connection", async () => {
  const h = harness();
  await assert.rejects(h.service.execute(context(), command({ toolName: "lookup_customer" })),
    isCode("TOOL_NAME_INVALID"));
  await assert.rejects(h.service.execute(context(), command({ arguments: {} })),
    isCode("TOOL_ARGUMENTS_INVALID"));
  assert.equal(h.engineCalls.length, 0);
});

test("BE-07 does not turn a completed execution into a failure when only audit fails", async () => {
  let auditErrors = 0;
  const service = new ToolExecutionService({
    authorizer: { assertExecutionAllowed: async () => undefined },
    catalog: { loadTarget: async () => candidate() },
    credentials: {
      withResolvedCredentialForContext: async (_c, _i, _a, callback) =>
        callback({ headers: {} }, { credentialId: "c", scope: "personal" })
    },
    engine: { execute: async () => ({ output: { ok: true } }) },
    confirmation: new DenyAllConfirmationVerifier(),
    audit: { write: async () => { throw new Error("audit unavailable"); } },
    onAuditError: () => { auditErrors += 1; }
  });
  const result = await service.execute(context(), command());
  assert.deepEqual(result.output, { ok: true });
  assert.equal(auditErrors, 1);
});

test("BE-07 rejects Tool limits above the deployment Connector policy", async () => {
  const engine = new RestToolExecutionEngine(neverCalledConnector(), {
    maxTimeoutMs: 3000, maxResponseBytes: 1024
  });
  const longTimeout = createExecutionPlan(tool({ executionConfig: { method: "GET", path: "/x", timeoutMs: 5000 } }));
  await assert.rejects(engine.execute({
    context: context(), plan: longTimeout, connection: connection({ timeoutMs: 5000 }), arguments: {}
  }), isCode("TOOL_EXECUTION_CONFIG_INVALID"));
  const largeResponse = createExecutionPlan(tool({ executionConfig: {
    method: "GET", path: "/x", maxResponseBytes: 2048
  } }));
  await assert.rejects(engine.execute({
    context: context(), plan: largeResponse, connection: connection({ timeoutMs: 1000 }), arguments: {}
  }), isCode("TOOL_EXECUTION_CONFIG_INVALID"));
});

const neverCalledConnector = (): Connector => ({
  request: async () => { throw new Error("connector must not be called"); }
});
