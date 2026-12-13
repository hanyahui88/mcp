import { randomUUID } from "node:crypto";
import { createTenantContext } from "@mcp/core";
import {
  OpenApiImportRepository,
  OutboxRepository,
  PlatformAdminRepository,
  ToolRepository,
  withTenantContext,
  type Database,
  type TenantRepository
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import type { OpenApiCandidate, OpenApiImportOptions, OpenApiImportResult } from "../../../../../adapters/openapi/dist/index.js";
import { MAX_DOCUMENT_BYTES } from "../../../../../adapters/openapi/dist/index.js";
import { ToolRegistryService } from "../tools/registry/tool-registry-service";
import { tenantActionAllowed } from "../authorization/policy";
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
  // 列表/详情统一暴露 importId，与创建响应和 OpenAPI 契约保持一致。
  return { ...safe, importId: safe.id };
}

/** 导入结果只在 worker 成功写入后读取；结构不完整按未就绪处理。 */
function parseResult(value: unknown): OpenApiImportResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("OPENAPI_IMPORT_NOT_READY", 409, "导入结果不可用");
  }
  const result = value as Partial<OpenApiImportResult>;
  if (!Array.isArray(result.candidates) || !Array.isArray(result.drafts)) {
    fail("OPENAPI_IMPORT_NOT_READY", 409, "导入结果不可用");
  }
  return result as OpenApiImportResult;
}

function parseSelection(value: unknown, candidates: readonly OpenApiCandidate[]): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("VALIDATION_FAILED", 400, "选择请求不合法");
  }
  const operations = (value as Record<string, unknown>).operationIds;
  if (!Array.isArray(operations) || operations.length > 500 ||
      operations.some((item) => typeof item !== "string" || item.length > 200)) {
    fail("VALIDATION_FAILED", 400, "operationIds 不合法");
  }
  const allowed = new Set(candidates.map((candidate) => candidate.operationId));
  const selected = [...new Set(operations as string[])];
  if (selected.some((operationId) => !allowed.has(operationId))) {
    fail("VALIDATION_FAILED", 400, "operationIds 包含未知候选");
  }
  return selected;
}

function readSelected(options: unknown): string[] {
  if (!options || typeof options !== "object" || Array.isArray(options)) return [];
  const value = (options as Record<string, unknown>).selectedOperations;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readCreatedDrafts(result: OpenApiImportResult): Array<{ toolId: string; externalName: string }> {
  const value = (result as OpenApiImportResult & {
    createdDrafts?: Array<{ toolId: string; externalName: string }>;
  }).createdDrafts;
  return Array.isArray(value) ? value.filter((item) =>
    item && typeof item.toolId === "string" && typeof item.externalName === "string") : [];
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
    return membership;
  }
  /** 导入会生成 Tool Draft，创建/选择属于工具管理权限。 */
  private async authorizeManager(session: PlatformSession, tenantId: string) {
    const membership = await this.authorize(session, tenantId);
    if (!tenantActionAllowed(membership.role, "tool.manage")) fail("AUTHORIZATION_DENIED", 403);
    return membership;
  }
  async create(session: PlatformSession, tenantId: string, input: OpenApiImportCreateInput, requestId: string) {
    await this.authorizeManager(session, tenantId);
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
  /** 读取成功导入的候选 API；未完成或失败时拒绝管理操作。 */
  async candidates(session: PlatformSession, tenantId: string, importId: string) {
    const row = await this.requireSucceeded(session, tenantId, importId);
    const result = parseResult(row.result);
    return { candidates: result.candidates };
  }

  /** 保存候选选择；只允许选择本次导入实际产出的 operationId。 */
  async select(session: PlatformSession, tenantId: string, importId: string, value: unknown) {
    await this.authorizeManager(session, tenantId);
    const row = await this.requireSucceeded(session, tenantId, importId);
    const parsed = parseSelection(value, parseResult(row.result).candidates);
    const [updated] = await withTenantContext(this.database, tenantId, (tx) =>
      new OpenApiImportRepository(tx, tenantId).updateOptions(
        importId, { ...(row.options as Record<string, unknown>), selectedOperations: parsed }));
    if (!updated) fail("OPENAPI_IMPORT_STATE_CHANGED", 409);
    return { importId, selectedOperations: parsed };
  }

  /**
   * 从已选择的候选生成租户 Tool Draft；结果逐条记录，重复调用不会重复创建。
   * Draft 仍需 Owner/Admin 通过 Tool Registry 审核发布，导入流程绝不自动发布。
   */
  async createDrafts(session: PlatformSession, tenantId: string, importId: string, requestId: string) {
    const row = await this.requireSucceeded(session, tenantId, importId);
    const result = parseResult(row.result);
    const selected = readSelected(row.options);
    const candidates = selected.length
      ? result.candidates.filter((candidate) => selected.includes(candidate.operationId))
      : result.candidates;
    const targets = new Map(candidates.map((candidate) => [`${candidate.method} ${candidate.path}`, candidate]));
    const drafts = result.drafts.filter((draft) => {
      const config = draft.executionConfig;
      const key = config && typeof config === "object" && "method" in config && "path" in config
        ? `${String(config.method).toUpperCase()} ${String(config.path)}` : "";
      return targets.has(key);
    });
    const registry = new ToolRegistryService(this.database, this.tenants, new PlatformAdminRepository(this.database));
    const created = [...readCreatedDrafts(result)];
    for (const draft of drafts) {
      if (created.some((item) => item.externalName === draft.externalName)) continue;
      const [existing] = await withTenantContext(this.database, tenantId, (tx) =>
        new ToolRepository(tx, tenantId).getTenantToolByName(draft.namespace, draft.externalName));
      if (existing) {
        created.push({ toolId: existing.id, externalName: draft.externalName });
        await withTenantContext(this.database, tenantId, (tx) =>
          new OpenApiImportRepository(tx, tenantId).updateResult(
            importId, { ...result, createdDrafts: created }));
        continue;
      }
      let toolId: string;
      try {
        toolId = (await registry.createTenantDraft(session, tenantId, draft, requestId)).tool.id;
      } catch (error) {
        // 并发请求先创建了同名 Draft 时，复用已有工具而不是让整个请求失败。
        const code = error instanceof Error && "code" in error && typeof error.code === "string"
          ? error.code : "";
        if (code !== "TOOL_NAME_CONFLICT" && code !== "TOOL_REGISTRY_INTERNAL_ERROR") throw error;
        const [existing] = await withTenantContext(this.database, tenantId, (tx) =>
          new ToolRepository(tx, tenantId).getTenantToolByName(draft.namespace, draft.externalName));
        if (!existing) throw error;
        toolId = existing.id;
      }
      created.push({ toolId, externalName: draft.externalName });
      await withTenantContext(this.database, tenantId, (tx) =>
        new OpenApiImportRepository(tx, tenantId).updateResult(
          importId, { ...result, createdDrafts: created }));
    }
    return { importId, drafts: created };
  }

  /** 取消尚未完成的导入；已成功/失败/取消的导入保持原状。 */
  async cancel(session: PlatformSession, tenantId: string, importId: string) {
    const membership = await this.authorize(session, tenantId);
    const [row] = await withTenantContext(this.database, tenantId, (tx) =>
      new OpenApiImportRepository(tx, tenantId).getById(importId));
    if (!row) fail("OPENAPI_IMPORT_NOT_FOUND", 404);
    if (row.createdBy !== session.userId && !tenantActionAllowed(membership.role, "tool.manage")) {
      fail("AUTHORIZATION_DENIED", 403);
    }
    const [cancelled] = await withTenantContext(this.database, tenantId, (tx) =>
      new OpenApiImportRepository(tx, tenantId).cancel(importId));
    if (!cancelled) fail("OPENAPI_IMPORT_NOT_CANCELLABLE", 409);
    return { importId, status: "cancelled" as const };
  }

  private async requireSucceeded(session: PlatformSession, tenantId: string, importId: string) {
    await this.authorize(session, tenantId);
    const [row] = await withTenantContext(this.database, tenantId, (tx) =>
      new OpenApiImportRepository(tx, tenantId).getById(importId));
    if (!row) fail("OPENAPI_IMPORT_NOT_FOUND", 404);
    if (row.status !== "succeeded") fail("OPENAPI_IMPORT_NOT_READY", 409, "导入尚未成功完成");
    return row;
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
