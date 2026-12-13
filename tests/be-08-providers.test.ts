import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PROVIDER_CAPABILITIES,
  ProviderModuleError,
  selectActiveProviderConfig,
  validateProviderConfigInput
} from "../apps/web/src/modules/providers/provider-contracts.js";
import { createRuntimeProvider } from "../apps/web/src/modules/providers/provider-runtime-factory.js";
import { ProviderRuntimeService } from "../apps/web/src/modules/providers/provider-runtime-service.js";
import type { ProviderCredentialReader } from "../apps/web/src/modules/providers/provider-runtime-service.js";
import type { TenantContext } from "../packages/core/src/tenant-context.js";

const context = (): TenantContext => ({
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  issuer: "https://issuer.example.test",
  platformSubject: "subject",
  scopes: [],
  requestId: "be08-request",
  expiresAt: Date.now() + 60_000
});

const config = (overrides: Record<string, unknown> = {}) => ({
  provider: "openai-compatible",
  displayName: "Team GPT",
  model: "gpt-test",
  baseUrl: "https://api.example.test/v1",
  enabled: true,
  isDefault: true,
  personalFallbackPolicy: "disabled",
  timeoutMs: 30_000,
  maxOutputTokens: null,
  ...overrides
});

const isCode = (code: string) => (error: unknown) =>
  error instanceof ProviderModuleError && error.code === code;

const runtimeConfig = (overrides: Record<string, unknown> = {}) => ({
  provider: "openai-compatible",
  model: "gpt-test",
  baseUrl: "https://api.example.test/v1",
  timeoutMs: 30_000,
  maxOutputTokens: null,
  endpointPolicy: async () => undefined,
  ...overrides
});

test("BE-08 declares provider capabilities explicitly instead of assuming parity", () => {
  for (const provider of ["qwen", "deepseek", "claude", "openai-compatible"]) {
    const capabilities = PROVIDER_CAPABILITIES[provider as keyof typeof PROVIDER_CAPABILITIES];
    assert.equal(capabilities.streaming, true, provider);
    assert.equal(capabilities.toolCalling, true, provider);
    assert.equal(capabilities.cancellation, true, provider);
    assert.equal(capabilities.jsonSchemaTools, true, provider);
    assert.equal(capabilities.tokenUsage, false, provider);
  }
});

test("BE-08 validates provider configuration input with a strict field allowlist", () => {
  const parsed = validateProviderConfigInput(config());
  assert.equal(parsed.provider, "openai-compatible");
  assert.equal(parsed.timeoutMs, 30_000);
  assert.throws(() => validateProviderConfigInput({ ...config(), tenantId: "forged" }),
    isCode("VALIDATION_FAILED"));
  assert.throws(() => validateProviderConfigInput(config({ provider: "unknown" })),
    isCode("VALIDATION_FAILED"));
  assert.throws(() => validateProviderConfigInput(config({ baseUrl: "ftp://example.test" })),
    isCode("VALIDATION_FAILED"));
  assert.throws(() => validateProviderConfigInput(config({ timeoutMs: 10 })),
    isCode("VALIDATION_FAILED"));
  assert.throws(() => validateProviderConfigInput(config({ personalFallbackPolicy: "always" })),
    isCode("VALIDATION_FAILED"));
});

test("BE-08 selects only enabled Provider configs and never uses a caller-supplied tenant", () => {
  const disabled = { id: "a", enabled: false, isDefault: true, provider: "qwen" };
  const fallbackDefault = { id: "b", enabled: true, isDefault: true, provider: "qwen" };
  const other = { id: "c", enabled: true, isDefault: false, provider: "claude" };
  assert.deepEqual(selectActiveProviderConfig([disabled, fallbackDefault, other]), fallbackDefault);
  assert.deepEqual(selectActiveProviderConfig([disabled, fallbackDefault, other], "c"), other);
  assert.throws(() => selectActiveProviderConfig([disabled], "a"), isCode("PROVIDER_CONFIG_DISABLED"));
  assert.throws(() => selectActiveProviderConfig([other], "missing"), isCode("PROVIDER_CONFIG_NOT_FOUND"));
  assert.throws(() => selectActiveProviderConfig([disabled]), isCode("PROVIDER_CONFIG_NOT_CONFIGURED"));
});

test("BE-08 creates the configured adapter with the resolved model and timeout", () => {
  assert.equal(createRuntimeProvider(runtimeConfig(), "test-key").providerName, "openai-compatible");
  assert.equal(createRuntimeProvider(runtimeConfig({ provider: "qwen" }), "test-key").providerName, "qwen");
  assert.equal(createRuntimeProvider(runtimeConfig({ provider: "deepseek", baseUrl: null }), "test-key").providerName,
    "deepseek");
  assert.equal(createRuntimeProvider(runtimeConfig({ provider: "claude", baseUrl: null }), "test-key").providerName,
    "claude");
});

test("BE-08 fails closed on missing Provider Base URL and sanitizes adapter errors", () => {
  assert.throws(() => createRuntimeProvider(runtimeConfig({ baseUrl: null }), "test-key"),
    isCode("PROVIDER_BASE_URL_REQUIRED"));
  assert.throws(() => createRuntimeProvider(runtimeConfig({ provider: "unknown" }), "test-key"),
    isCode("PROVIDER_UNSUPPORTED"));
  assert.throws(() => createRuntimeProvider(runtimeConfig(), ""), isCode("PROVIDER_CREDENTIAL_UNAVAILABLE"));
  try {
    createRuntimeProvider(runtimeConfig({ baseUrl: "http://api.example.test" }), "top-secret-key");
    assert.fail("expected invalid base URL");
  } catch (error) {
    assert.equal(error instanceof ProviderModuleError, true);
    assert.equal((error as Error).message.includes("top-secret-key"), false);
  }
});

test("BE-08 zeroizes the BYOK Buffer even when a caller retains the Provider instance", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const authorizationHeaders: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    authorizationHeaders.push(new Headers(init?.headers).get("authorization") ?? "");
    return new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "ok" } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const reader: ProviderCredentialReader = {
    withResolvedProviderCredentialForContext: async (_context, _configId, callback) => {
      const secret = Buffer.from("short-lived-key");
      try {
        return await callback(secret, {
          credentialId: "credential-1", scope: "personal",
          config: runtimeConfig()
        });
      } finally {
        secret.fill(0);
      }
    }
  };
  try {
    const service = new ProviderRuntimeService(reader);
    const retainedProvider = await service.withProvider(context(), null, async (provider, metadata) => {
      seen.push(metadata as unknown as Record<string, unknown>);
      assert.equal(provider.providerName, "openai-compatible");
      await provider.generate({ messages: [{ role: "user", content: "ping" }], tools: [] });
      return provider;
    });

    assert.equal(authorizationHeaders[0], "Bearer short-lived-key");
    await assert.rejects(
      retainedProvider.generate({ messages: [{ role: "user", content: "ping" }], tools: [] }),
      /Provider credential scope has ended/
    );
    assert.equal(authorizationHeaders.length, 1);
    assert.equal(authorizationHeaders[0], "Bearer short-lived-key");
    assert.equal(seen[0]?.credentialId, "credential-1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("BE-08 zeroizes the same credential Buffer for retained Claude streaming adapters", async () => {
  const headers: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    headers.push(new Headers(init?.headers).get("x-api-key") ?? "");
    const request = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    if (request.stream) {
      return new Response([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"m1"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
      ].join(""), { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    return new Response(JSON.stringify({
      stop_reason: "end_turn",
      content: [{ type: "text", text: "ok" }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const reader: ProviderCredentialReader = {
    withResolvedProviderCredentialForContext: async (_context, _configId, callback) => {
      const secret = Buffer.from("claude-short-lived-key");
      try {
        return await callback(secret, {
          credentialId: "credential-claude", scope: "personal",
          config: runtimeConfig({ provider: "claude", baseUrl: "https://api.example.test" })
        });
      } finally {
        secret.fill(0);
      }
    }
  };
  try {
    const retainedProvider = await new ProviderRuntimeService(reader).withProvider(
      context(), null, async (provider) => {
        assert.equal(provider.providerName, "claude");
        await provider.stream({
          messages: [{ role: "user", content: "ping" }],
          tools: [],
          onEvent: () => undefined
        });
        return provider;
      }
    );
    assert.equal(headers[0], "claude-short-lived-key");
    await assert.rejects(
      retainedProvider.generate({ messages: [{ role: "user", content: "ping" }], tools: [] }),
      /Provider credential scope has ended/
    );
    assert.equal(headers.length, 1);
    assert.equal(headers[0], "claude-short-lived-key");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("BE-08 propagates credential resolution failures without falling back", async () => {
  const reader: ProviderCredentialReader = {
    withResolvedProviderCredentialForContext: async () => {
      throw new ProviderModuleError("PERSONAL_CREDENTIAL_EXPIRED", 409);
    }
  };
  await assert.rejects(
    new ProviderRuntimeService(reader).withProvider(context(), "config-1", async () => ({ ok: true })),
    isCode("PERSONAL_CREDENTIAL_EXPIRED")
  );
});