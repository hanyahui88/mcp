import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import {
  ToolConfirmationRequestSchema,
  ToolExecutionCommandSchema
} from "@mcp/contracts";
import { TenantService } from "@/modules/tenant/tenant-service";
import { ToolExecutionServiceError } from "@/modules/tools/execution/tool-execution-service";
import { ToolConfirmationError } from "@/modules/tools/execution/tool-execution-confirmation-service";
import { withToolExecutionRuntime } from "@/server/identity";

export const runtime = "nodejs";

const PATH = "/api/internal/mcp/tool-action";
const MAX_CLOCK_SKEW_SECONDS = 60;

interface SignedTenantContext {
  tenantId: string;
  userId: string;
  issuer: string;
  platformSubject: string;
  clientId: string;
  authorizationId: string;
  scopes: string[];
  requestId: string;
  expiresAt: number;
}

function errorResponse(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

/** 仅信任 MCP 服务的 HMAC 请求；签名覆盖原始 body，不能从 JSON 重新序列化后验签。 */
function verifySignature(request: NextRequest, rawBody: string): boolean {
  const secret = process.env.MCP_INTERNAL_API_HMAC_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) return false;
  const timestamp = request.headers.get("x-mcp-internal-timestamp") ?? "";
  const nonce = request.headers.get("x-mcp-internal-nonce") ?? "";
  const signature = request.headers.get("x-mcp-internal-signature") ?? "";
  if (!/^\d{10}$/.test(timestamp) || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const issuedAt = Number(timestamp);
  if (!Number.isSafeInteger(issuedAt) || Math.abs(Math.floor(Date.now() / 1000) - issuedAt) > MAX_CLOCK_SKEW_SECONDS) return false;
  const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");
  const canonical = [timestamp, nonce, "POST", PATH, bodyHash].join("\n");
  const expected = createHmac("sha256", secret).update(canonical, "utf8").digest();
  const supplied = Buffer.from(signature, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function parseContext(value: unknown): SignedTenantContext | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.tenantId !== "string" || typeof v.userId !== "string" ||
      typeof v.issuer !== "string" || typeof v.platformSubject !== "string" ||
      typeof v.clientId !== "string" || typeof v.authorizationId !== "string" ||
      typeof v.requestId !== "string" || typeof v.expiresAt !== "number" ||
      !Array.isArray(v.scopes) || !v.scopes.every((scope) => typeof scope === "string")) return null;
  if (v.scopes.length > 100 || v.expiresAt <= Date.now()) return null;
  return v as unknown as SignedTenantContext;
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  if (rawBody.length > 64_000 || !verifySignature(request, rawBody)) return errorResponse("INTERNAL_AUTHENTICATION_FAILED", 401);

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return errorResponse("MCP_TOOL_COMMAND_INVALID", 400);
    body = parsed as Record<string, unknown>;
  } catch {
    return errorResponse("MCP_TOOL_COMMAND_INVALID", 400);
  }

  const context = parseContext(body.context);
  if (!context || !context.scopes.includes("tools:call")) return errorResponse("MCP_TENANT_CONTEXT_INVALID", 403);
  const action = body.action;
  if (action !== "execute" && action !== "request_confirmation" && action !== "approve_confirmation") {
    return errorResponse("MCP_TOOL_ACTION_INVALID", 400);
  }

  try {
    return await withToolExecutionRuntime(async ({ tenants, toolExecution, confirmations, mcpPrincipals }) => {
      // HMAC 防伪造，nonce 唯一约束防止同一内部请求被重放。
      const nonce = request.headers.get("x-mcp-internal-nonce")!;
      const issuedAt = Number(request.headers.get("x-mcp-internal-timestamp"));
      const accepted = await mcpPrincipals.consumeInternalNonce(
        createHash("sha256").update(nonce, "utf8").digest(),
        new Date((issuedAt + MAX_CLOCK_SKEW_SECONDS) * 1000)
      );
      if (!accepted) return errorResponse("INTERNAL_REQUEST_REPLAYED", 401);

      // 每次执行重新验证授权记录、客户端状态、撤销状态及租户成员状态。
      const authorization = await mcpPrincipals.findActiveAuthorizationById({
        tenantId: context.tenantId,
        userId: context.userId,
        authorizationId: context.authorizationId,
        clientId: context.clientId,
        issuer: context.issuer
      });
      if (!authorization || !authorization.scopes.includes("tools:call") ||
          !context.scopes.every((scope) => authorization.scopes.includes(scope))) {
        return errorResponse("MCP_AUTHORIZATION_REVOKED_OR_EXPIRED", 403);
      }
      const expiresAt = new Date(Math.min(context.expiresAt, authorization.expiresAt.getTime()));
      if (expiresAt.getTime() <= Date.now()) return errorResponse("MCP_AUTHORIZATION_EXPIRED", 401);

      const session = {
        sessionId: authorization.id,
        userId: context.userId,
        issuer: context.issuer,
        subject: context.platformSubject,
        displayName: "MCP OAuth user",
        emailSnapshot: null,
        expiresAt,
        scopes: context.scopes,
        clientId: context.clientId,
        authorizationId: authorization.id
      };
      const { context: tenantContext } = await new TenantService(tenants).authorize(
        session, context.tenantId, context.requestId
      );

      if (action === "execute") {
        const command = ToolExecutionCommandSchema.parse(body.command);
        const result = await toolExecution.execute(tenantContext, command);
        return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
      }
      if (action === "request_confirmation") {
        const command = ToolConfirmationRequestSchema.parse(body.command);
        const result = await confirmations.requestConfirmation(tenantContext, command);
        return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
      }
      if (typeof body.challengeId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.challengeId)) {
        return errorResponse("TOOL_CONFIRMATION_INVALID", 400);
      }
      const result = await confirmations.approveConfirmation(tenantContext, body.challengeId);
      return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) {
    if (error instanceof ToolExecutionServiceError || error instanceof ToolConfirmationError) {
      return errorResponse(error.code, error.status);
    }
    if (error instanceof Error && error.name === "ZodError") return errorResponse("TOOL_COMMAND_INVALID", 400);
    return errorResponse("MCP_TOOL_EXECUTION_FAILED", 500);
  }
}
