import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { TenantContext, ToolExecutionConfirmationPort } from "@mcp/core";
import {
  AuditLogRepository, ToolConfirmationRepository, ToolRepository, type Database, type TenantRepository, withTenantContext
} from "@mcp/database";
import { ToolExecutionAuthorizer, ToolExecutionAuthorizationError } from "./tool-execution-authorizer";
import { hashToolArguments, validateToolArguments, ToolInputValidationError } from "./tool-input-validator";

const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

export class ToolConfirmationError extends Error {
  constructor(readonly code: string, readonly status = 400) {
    super(code);
    this.name = "ToolConfirmationError";
  }
}

function fail(code: string, status = 400): never {
  throw new ToolConfirmationError(code, status);
}

function tokenDigest(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function parseToolName(value: string): { namespace: string; externalName: string } {
  const separator = value.indexOf(".");
  if (separator < 1 || separator === value.length - 1) fail("TOOL_NAME_INVALID");
  return { namespace: value.slice(0, separator), externalName: value.slice(separator + 1) };
}

interface ConfirmationCommand {
  toolName: string;
  arguments: Record<string, unknown>;
}

/** 高风险确认流程：请求挑战、用户明确批准后签发不透明 Token，执行时原子消费。 */
export class ToolExecutionConfirmationService implements ToolExecutionConfirmationPort {
  private readonly authorizer: ToolExecutionAuthorizer;

  constructor(private readonly database: Database, tenants: TenantRepository) {
    this.authorizer = new ToolExecutionAuthorizer(tenants);
  }

  /** 创建待确认挑战，不签发 Token；调用方必须展示返回的工具和参数并等待用户操作。 */
  async requestConfirmation(context: TenantContext, command: ConfirmationCommand) {
    await this.authorize(context);
    const name = parseToolName(command.toolName);
    const prepared = await withTenantContext(this.database, context.tenantId, async (tx) => {
      const [definition] = await new ToolRepository(tx, context.tenantId)
        .getPublishedExecutionDefinition(name.namespace, name.externalName);
      if (!definition || definition.tool.status !== "published") fail("TOOL_NOT_FOUND_OR_NOT_PUBLISHED", 404);
      const inputSchema = definition.version.inputSchema as Record<string, unknown>;
      const confirmationPolicy = definition.version.confirmationPolicy as Record<string, unknown>;
      const argumentsValue = this.validateArguments(inputSchema, command.arguments);
      const required = definition.tool.riskLevel === "high" || confirmationPolicy.required === true;
      if (!required) fail("TOOL_CONFIRMATION_NOT_REQUIRED", 409);
      return {
        toolId: definition.tool.id,
        toolVersionId: definition.version.id,
        argumentsValue,
        argumentsHash: hashToolArguments({
          toolId: definition.tool.id, versionId: definition.version.id, arguments: argumentsValue
        }),
        expiresAt: new Date(Date.now() + CONFIRMATION_TTL_MS)
      };
    });

    const challengeId = randomUUID();
    await withTenantContext(this.database, context.tenantId, async (tx) => {
      const [created] = await new ToolConfirmationRepository(tx, context.tenantId).create({
        id: challengeId,
        userId: context.userId,
        toolId: prepared.toolId,
        toolVersionId: prepared.toolVersionId,
        toolName: command.toolName,
        argumentsHash: prepared.argumentsHash,
        expiresAt: prepared.expiresAt
      });
      if (!created) fail("TOOL_CONFIRMATION_CREATE_FAILED", 503);
      await new AuditLogRepository(tx, context.tenantId).append({
        actorType: "user", actorUserId: context.userId, action: "tool.confirmation.request",
        resourceType: "tool", resourceId: prepared.toolId, outcome: "success", requestId: context.requestId,
        metadata: { challengeId, toolVersionId: prepared.toolVersionId }
      });
    });

    return {
      challengeId,
      toolName: command.toolName,
      arguments: prepared.argumentsValue,
      expiresAt: prepared.expiresAt.toISOString()
    };
  }

  /** 用户明确点击批准后才签发 Token；Token 仅在本次响应中返回一次。 */
  async approveConfirmation(context: TenantContext, challengeId: string) {
    await this.authorize(context);
    const token = randomBytes(32).toString("base64url");
    const tokenHash = tokenDigest(token);
    const issued = await withTenantContext(this.database, context.tenantId, async (tx) => {
      const repository = new ToolConfirmationRepository(tx, context.tenantId);
      const [challenge] = await repository.lockForApproval(challengeId, context.userId);
      if (!challenge) fail("TOOL_CONFIRMATION_INVALID_OR_EXPIRED", 403);

      const name = parseToolName(challenge.toolName);
      const [definition] = await new ToolRepository(tx, context.tenantId)
        .getPublishedExecutionDefinition(name.namespace, name.externalName);
      if (!definition || definition.tool.id !== challenge.toolId ||
          definition.version.id !== challenge.toolVersionId ||
          definition.tool.status !== "published") {
        fail("TOOL_CONFIRMATION_STALE", 409);
      }
      const [updated] = await repository.issue(challenge.id, context.userId, tokenHash);
      if (!updated) return false;
      await new AuditLogRepository(tx, context.tenantId).append({
        actorType: "user", actorUserId: context.userId, action: "tool.confirmation.approve",
        resourceType: "tool", resourceId: challenge.toolId, outcome: "success", requestId: context.requestId,
        metadata: { challengeId: challenge.id, toolVersionId: challenge.toolVersionId }
      });
      return true;
    });
    if (!issued) fail("TOOL_CONFIRMATION_INVALID_OR_EXPIRED", 403);
    return { confirmationToken: token, expiresInSeconds: Math.floor(CONFIRMATION_TTL_MS / 1000) };
  }

  private async authorize(context: TenantContext): Promise<void> {
    try {
      await this.authorizer.authorize(context);
    } catch (error) {
      if (error instanceof ToolExecutionAuthorizationError) fail(error.code, error.status);
      throw error;
    }
  }

  private validateArguments(schema: Record<string, unknown>, value: unknown): Record<string, unknown> {
    try {
      return validateToolArguments(schema, value);
    } catch (error) {
      if (error instanceof ToolInputValidationError) fail(error.code, 400);
      throw error;
    }
  }

  /** 执行入口消费：Token、用户、租户、工具、版本和参数摘要必须全部匹配。 */
  async verifyAndConsume(input: {
    context: TenantContext;
    confirmationToken: string;
    toolId: string;
    toolVersionId: string;
    argumentsHash: string;
  }): Promise<boolean> {
    await this.authorize(input.context);
    if (!/^[A-Za-z0-9_-]{40,128}$/.test(input.confirmationToken)) return false;
    const tokenHash = tokenDigest(input.confirmationToken);
    return withTenantContext(this.database, input.context.tenantId, async (tx) => {
      const repository = new ToolConfirmationRepository(tx, input.context.tenantId);
      const [challenge] = await repository.lockIssuedToken(tokenHash, input.context.userId);
      if (!challenge ||
          challenge.toolId !== input.toolId ||
          challenge.toolVersionId !== input.toolVersionId ||
          challenge.argumentsHash !== input.argumentsHash) return false;
      const [consumed] = await repository.consume({
        id: challenge.id,
        userId: input.context.userId,
        tokenHash,
        toolId: input.toolId,
        toolVersionId: input.toolVersionId,
        argumentsHash: input.argumentsHash
      });
      if (!consumed) return false;
      await new AuditLogRepository(tx, input.context.tenantId).append({
        actorType: "user", actorUserId: input.context.userId, action: "tool.confirmation.consume",
        resourceType: "tool", resourceId: input.toolId, outcome: "success", requestId: input.context.requestId,
        metadata: { challengeId: challenge.id, toolVersionId: input.toolVersionId }
      });
      return true;
    });
  }
}
