import { randomUUID } from "node:crypto";

/**
 * QA-01 测试数据工厂。
 *
 * 只生成合成数据，使用 example.test 域名和随机 UUID，禁止引用生产账号、
 * 真实邮箱、真实 Token 或客户数据。工厂返回可被领域校验器直接消费的结构。
 */
export const testId = (): string => randomUUID();

export interface UserFixture {
  readonly userId: string;
  readonly displayName: string;
  readonly email: string;
}

export function userFixture(overrides: Partial<UserFixture> = {}): UserFixture {
  const id = overrides.userId ?? testId();
  return {
    userId: id,
    displayName: overrides.displayName ?? `Synthetic User ${id.slice(0, 8)}`,
    email: overrides.email ?? `user-${id.slice(0, 8)}@example.test`
  };
}

export interface TenantFixture {
  readonly tenantId: string;
  readonly name: string;
  readonly slug: string;
  readonly createdBy: string;
}

export function tenantFixture(overrides: Partial<TenantFixture> = {}): TenantFixture {
  const id = overrides.tenantId ?? testId();
  return {
    tenantId: id,
    name: overrides.name ?? `Synthetic Tenant ${id.slice(0, 8)}`,
    slug: overrides.slug ?? `synthetic-${id.slice(0, 8)}`,
    createdBy: overrides.createdBy ?? testId()
  };
}

export function connectionFixture(overrides: Record<string, unknown> = {}) {
  return {
    name: "Synthetic CRM",
    systemType: "rest",
    environment: "development",
    baseUrl: "https://crm.example.test/api",
    authType: "bearer",
    fallbackPolicy: "user_only",
    timeoutMs: 5000,
    ...overrides
  };
}

export function providerConfigFixture(overrides: Record<string, unknown> = {}) {
  return {
    provider: "openai-compatible",
    displayName: "Synthetic Provider",
    model: "synthetic-model",
    baseUrl: "https://provider.example.test/v1",
    enabled: true,
    isDefault: true,
    personalFallbackPolicy: "disabled",
    timeoutMs: 30_000,
    maxOutputTokens: null,
    ...overrides
  };
}

export function toolDefinitionFixture(overrides: Record<string, unknown> = {}) {
  return {
    namespace: "synthetic",
    internalName: "lookup",
    externalName: "lookup",
    description: "Synthetic lookup tool",
    riskLevel: "low",
    connectionId: null,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 } },
      required: ["id"],
      additionalProperties: false
    },
    executionConfig: { method: "GET", path: "/items/{id}" },
    responseMapping: null,
    confirmationPolicy: { required: false },
    idempotencyPolicy: { enabled: false },
    ...overrides
  };
}

export function skillFixture(overrides: Record<string, unknown> = {}) {
  return {
    name: "synthetic-skill",
    description: "Synthetic skill description",
    content: "---\nname: synthetic-skill\ndescription: Synthetic skill\n---\n\n# Synthetic\n\n仅用于测试。",
    ...overrides
  };
}

export function taskCreateFixture(overrides: Record<string, unknown> = {}) {
  return {
    toolId: testId(),
    toolVersionId: testId(),
    connectionId: null,
    input: { id: "synthetic-1" },
    idempotencyKey: `idem-${testId()}`,
    ...overrides
  };
}

export function fileFixture(overrides: Record<string, unknown> = {}) {
  return {
    storageProvider: "s3",
    bucket: "synthetic-bucket",
    objectKey: `tenant/${testId()}/synthetic.txt`,
    originalFilename: "synthetic.txt",
    contentType: "text/plain",
    sizeBytes: 12,
    checksumSha256: "0".repeat(64),
    status: "available",
    ...overrides
  };
}

/** 生成互不相同的 UUID 列表，便于批量夹具。 */
export function ids(count: number): string[] {
  return Array.from({ length: count }, () => testId());
}