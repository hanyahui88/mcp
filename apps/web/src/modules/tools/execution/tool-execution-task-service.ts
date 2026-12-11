import { randomUUID } from "node:crypto";
import type { TenantContext, ToolExecutionCommand } from "@mcp/core";
import { ToolExecutionCommandSchema } from "@mcp/contracts";
import {
  IdempotencyRepository, OutboxRepository, TaskRepository, ToolRepository,
  type Database, withTenantContext
} from "@mcp/database";
import { hashToolArguments, validateToolArguments } from "./tool-input-validator";

export class ToolExecutionTaskError extends Error {
  constructor(readonly code: string, readonly status = 400) {
    super(code);
    this.name = "ToolExecutionTaskError";
  }
}

/** 事务化创建异步任务：tasks + idempotency_records + outbox_events 同事务提交。 */
export class ToolExecutionTaskService {
  constructor(private readonly database: Database) {}

  async enqueue(context: TenantContext, rawCommand: ToolExecutionCommand): Promise<{
    taskId: string;
    status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "expired";
    reused: boolean;
  }> {
    const command = ToolExecutionCommandSchema.parse(rawCommand);
    const idempotencyKey = command.idempotencyKey;
    if (!idempotencyKey) throw new ToolExecutionTaskError("IDEMPOTENCY_KEY_REQUIRED", 400);
    // 一次性确认 Token 不允许落库或进入 Redis；高风险工具必须走在线同步确认执行。
    if (command.confirmationToken) throw new ToolExecutionTaskError("TOOL_CONFIRMATION_TOKEN_NOT_QUEUEABLE", 400);

    const separator = command.toolName.indexOf(".");
    if (separator < 1 || separator === command.toolName.length - 1) {
      throw new ToolExecutionTaskError("TOOL_NAME_INVALID", 400);
    }
    const namespace = command.toolName.slice(0, separator);
    const externalName = command.toolName.slice(separator + 1);

    return withTenantContext(this.database, context.tenantId, async (transaction) => {
      const [definition] = await new ToolRepository(transaction, context.tenantId)
        .getPublishedExecutionDefinition(namespace, externalName);
      if (!definition) throw new ToolExecutionTaskError("TOOL_NOT_FOUND_OR_NOT_PUBLISHED", 404);

      const { tool, version } = definition;
      const inputSchema = version.inputSchema as Record<string, unknown>;
      const executionConfig = version.executionConfig as Record<string, unknown>;
      const confirmationPolicy = version.confirmationPolicy as Record<string, unknown>;
      const args = validateToolArguments(inputSchema, command.arguments);
      if (tool.riskLevel === "high" || confirmationPolicy.required === true) {
        throw new ToolExecutionTaskError("ASYNC_HIGH_RISK_CONFIRMATION_UNSUPPORTED", 409);
      }

      const connectionId = tool.connectionId ??
        (typeof executionConfig.connectionId === "string" ? executionConfig.connectionId : null);
      const requestHash = hashToolArguments({
        toolId: tool.id,
        toolVersionId: version.id,
        arguments: args
      });
      const scope = `tool-task:${tool.id}:version:${version.id}:user:${context.userId}`;
      const idempotency = new IdempotencyRepository(transaction, context.tenantId);
      const existing = await idempotency.getAny(scope, idempotencyKey);
      const now = Date.now();
      if (existing[0] && existing[0].expiresAt.getTime() > now) {
        if (existing[0].requestHash !== requestHash) {
          throw new ToolExecutionTaskError("IDEMPOTENCY_KEY_CONFLICT", 409);
        }
        if (existing[0].resourceType === "task" && existing[0].resourceId) {
          const [existingTask] = await new TaskRepository(transaction, context.tenantId)
            .getById(existing[0].resourceId);
          if (existingTask) {
            return { taskId: existingTask.id, status: existingTask.status as
              "queued" | "running" | "succeeded" | "failed" | "cancelled" | "expired", reused: true };
          }
        }
        throw new ToolExecutionTaskError("IDEMPOTENCY_IN_PROGRESS", 409);
      }

      const taskId = randomUUID();
      const taskRepo = new TaskRepository(transaction, context.tenantId);
      await taskRepo.create({
        id: taskId,
        createdBy: context.userId,
        connectionId,
        toolId: tool.id,
        toolVersionId: version.id,
        status: "queued",
        priority: 0,
        input: {
          command: { ...command, arguments: args },
          context: {
            tenantId: context.tenantId,
            userId: context.userId,
            issuer: context.issuer,
            platformSubject: context.platformSubject,
            ...(context.clientId ? { clientId: context.clientId } : {}),
            ...(context.authorizationId ? { authorizationId: context.authorizationId } : {}),
            scopes: [...context.scopes],
            requestId: context.requestId,
            expiresAt: context.expiresAt
          }
        },
        output: null,
        errorCode: null,
        errorMessage: null,
        scheduledAt: new Date(),
        expiresAt: new Date(now + 24 * 60 * 60 * 1000)
      });

      await new OutboxRepository(transaction, context.tenantId).enqueue({
        id: randomUUID(),
        aggregateType: "task",
        aggregateId: taskId,
        eventType: "tool.execute",
        payload: { taskId },
        status: "pending",
        attempts: 0,
        availableAt: new Date()
      });

      if (existing[0]) {
        const [reset] = await idempotency.resetExpired(scope, idempotencyKey, {
          requestHash,
          expiresAt: new Date(now + 24 * 60 * 60 * 1000)
        });
        if (!reset) throw new ToolExecutionTaskError("IDEMPOTENCY_IN_PROGRESS", 409);
        await idempotency.complete(reset.id, { taskId }, { type: "task", id: taskId });
      } else {
        await idempotency.create({
          id: randomUUID(),
          scope,
          idempotencyKey: command.idempotencyKey,
          requestHash,
          status: "completed",
          response: { taskId },
          resourceType: "task",
          resourceId: taskId,
          expiresAt: new Date(now + 24 * 60 * 60 * 1000)
        });
      }

      return { taskId, status: "queued", reused: false };
    }).catch((error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "23505") {
        throw new ToolExecutionTaskError("IDEMPOTENCY_IN_PROGRESS", 409);
      }
      throw error;
    });
  }
}
