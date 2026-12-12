import { randomUUID } from "node:crypto";
import { createTenantContext } from "@mcp/core";
import {
  OpenApiImportRepository,
  OutboxRepository,
  withTenantContext,
  type Database,
  type TenantRepository
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import type { OpenApiImportOptions, OpenApiImportResult } from "../../../../../adapters/openapi/dist/index.js";
import { MAX_DOCUMENT_BYTES } from "../../../../../adapters/openapi/dist/index.js";
import { OpenApiImportService, OpenApiImportServiceError } from "./openapi-import-service";

export interface OpenApiImportCreateInput {
  readonly sourceUrl?: string;
  readonly document?: string;
  readonly options: OpenApiImportOptions;
}
function fail(code: string, status: number, message = code): never {
  throw new OpenApiImportServiceError(code, status, message);
}
function validateSource(input: OpenApiImportCreateInput) {
  const hasUrl = typeof input.sourceUrl === "string";
  const hasDocument = typeof input.document === "string";
  if (hasUrl === hasDocument) fail("VALIDATION_FAILED", 400, "必须且只能提供 sourceUrl 或 document");
  if (hasUrl) {
    let url: URL;
    try { url = new URL(input.sourceUrl!); } catch { fail("INVALID_OPENAPI_URL", 400, "OpenAPI URL 不合法"); }
    if (input.sourceUrl!.length > 4_096 || url.protocol !== "https:" || url.username || url.password || url.hash) {
      fail("INVALID_OPENAPI_URL", 400, "OpenAPI URL 必须是不含凭证和片段的 HTTPS 地址");
    }
    return { sourceType: "url" as const, sourceUrl: url.toString() };
  }
  if (Buffer.byteLength(input.document!, "utf8") > MAX_DOCUMENT_BYTES) {
    fail("OPENAPI_DOCUMENT_TOO_LARGE", 413, "OpenAPI 文档超过允许的大小");
  }
  return { sourceType: "text" as const, sourceDocument: input.document! };
}
function publicRecord(row: Record<string, unknown>) {
  const { sourceDocument: _document, sourceUrl: _url, ...safe } = row;
  return safe;
}

/** OpenAPI 异步导入应用服务；数据库保存任务事实，Outbox 负责可靠唤醒 Worker。 */
export class OpenApiImportJobService {
  constructor(
    private readonly database: Database,
    private readonly tenants: TenantRepository,
    private readonly importer: OpenApiImportService
  ) {}
  private async authorize(session: PlatformSession, tenantId: string) {
    if (session.expiresAt.getTime() <= Date.now()) fail("AUTHENTICATION_REQUIRED", 401);
    const membership = await this.tenants.resolveMembership(session.userId, tenantId);
    if (!membership) fail("TENANT_MEMBERSHIP_REQUIRED", 403);
  }
  async create(session: PlatformSession, tenantId: string, input: OpenApiImportCreateInput, requestId: string) {
    await this.authorize(session, tenantId);
    if (!input || typeof input !== "object" || !input.options ||
        !/^[a-z][a-z0-9_-]{0,99}$/.test(input.options.namespace) ||
        (input.options.includeOperations !== undefined &&
          (!Array.isArray(input.options.includeOperations) || input.options.includeOperations.length > 500 ||
            input.options.includeOperations.some((item) => typeof item !== "string" || item.length > 200))) ||
        (input.options.excludeTags !== undefined &&
          (!Array.isArray(input.options.excludeTags) || input.options.excludeTags.length > 100 ||
            input.options.excludeTags.some((item) => typeof item !== "string" || item.length > 100)))) {
      fail("VALIDATION_FAILED", 400, "OpenAPI 导入选项不合法");
    }
    if (input.options.connectionId !== undefined && input.options.connectionId !== null &&
        (typeof input.options.connectionId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.options.connectionId))) {
      fail("VALIDATION_FAILED", 400, "connectionId 不合法");
    }
    const source = validateSource(input);
    const context = createTenantContext({
      tenantId, userId: session.userId, issuer: session.issuer,
      platformSubject: session.subject, scopes: [], requestId,
      expiresAt: session.expiresAt.getTime()
    });
    if (input.options.connectionId) await this.importer.verifyConnection(context, input.options.connectionId);
    const id = randomUUID();
    const options = {
      namespace: input.options.namespace,
      ...(input.options.connectionId ? { connectionId: input.options.connectionId } : {}),
      ...(input.options.includeOperations ? { includeOperations: [...input.options.includeOperations] } : {}),
      ...(input.options.excludeTags ? { excludeTags: [...input.options.excludeTags] } : {})
    };
    return withTenantContext(this.database, tenantId, async (tx) => {
      const [record] = await new OpenApiImportRepository(tx, tenantId).create({
        id, createdBy: session.userId, connectionId: input.options.connectionId ?? null,
        ...source, options, status: "queued"
      });
      if (!record) fail("OPENAPI_IMPORT_CREATE_FAILED", 500);
      await new OutboxRepository(tx, tenantId).enqueue({
        aggregateType: "openapi_import", aggregateId: id,
        eventType: "openapi.import.queued", payload: { importId: id }
      });
      return { importId: id, status: "queued", createdAt: record.createdAt };
    });
  }
  async get(session: PlatformSession, tenantId: string, importId: string) {
    await this.authorize(session, tenantId);
    const [row] = await withTenantContext(this.database, tenantId, (tx) =>
      new OpenApiImportRepository(tx, tenantId).getById(importId));
    if (!row) fail("OPENAPI_IMPORT_NOT_FOUND", 404);
    return publicRecord(row as unknown as Record<string, unknown>);
  }
  /** 仅允许经过签名内部 API 的 Worker 调用；身份和文档所有权从数据库重建。 */
  async process(tenantId: string, importId: string, workerId: string, requestId: string) {
    const [claimed] = await withTenantContext(this.database, tenantId, (tx) =>
      new OpenApiImportRepository(tx, tenantId).claim(importId));
    if (!claimed) {
      const [current] = await withTenantContext(this.database, tenantId, (tx) =>
        new OpenApiImportRepository(tx, tenantId).getById(importId));
      if (!current) fail("OPENAPI_IMPORT_NOT_FOUND", 404);
      if (current.status === "processing" && current.lockedAt) {
        const retryAt = new Date(current.lockedAt.getTime() + 5 * 60_000 + 1_000);
        await withTenantContext(this.database, tenantId, (tx) =>
          new OutboxRepository(tx, tenantId).enqueue({
            aggregateType: "openapi_import", aggregateId: importId,
            eventType: "openapi.import.queued", payload: { importId }, availableAt: retryAt
          }));
      }
      return { importId, status: current.status };
    }
    const context = createTenantContext({
      tenantId, userId: claimed.createdBy, issuer: "https://worker.internal",
      platformSubject: `worker:${workerId}`, scopes: [], requestId,
      expiresAt: Date.now() + 10 * 60_000
    });
    try {
      const membership = await this.tenants.resolveMembership(claimed.createdBy, tenantId);
      if (!membership) fail("TENANT_MEMBERSHIP_REQUIRED", 403);
      if (claimed.connectionId) await this.importer.verifyConnection(context, claimed.connectionId);
      const options = claimed.options as OpenApiImportOptions;
      const result: OpenApiImportResult = claimed.sourceType === "url"
        ? await this.importer.importFromUrl(context, claimed.sourceUrl!, options)
        : await this.importer.importFromText(context, claimed.sourceDocument!, options);
      await withTenantContext(this.database, tenantId, (tx) =>
        new OpenApiImportRepository(tx, tenantId).complete(importId, result));
      return { importId, status: "succeeded", result };
    } catch (error) {
      const retryable = error instanceof OpenApiImportServiceError && (error.status === 429 || error.status >= 500);
      if (retryable && claimed.attempts < 5) {
        const retryAt = new Date(Date.now() + Math.min(1_000 * 2 ** Math.max(0, claimed.attempts - 1), 60_000));
        await withTenantContext(this.database, tenantId, async (tx) => {
          await new OpenApiImportRepository(tx, tenantId).retry(importId);
          await new OutboxRepository(tx, tenantId).enqueue({
            aggregateType: "openapi_import", aggregateId: importId,
            eventType: "openapi.import.queued", payload: { importId }, availableAt: retryAt
          });
        });
        return { importId, status: "queued" };
      }
      const code = error instanceof OpenApiImportServiceError ? error.code : "OPENAPI_IMPORT_FAILED";
      const message = error instanceof OpenApiImportServiceError ? error.message : "OpenAPI 导入失败";
      await withTenantContext(this.database, tenantId, (tx) =>
        new OpenApiImportRepository(tx, tenantId).fail(importId, { code, message }));
      return { importId, status: "failed", errorCode: code, errorMessage: message };
    }
  }
}
