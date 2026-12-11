import { createHash, createHmac, randomBytes } from "node:crypto";
import type { McpTenantContext } from "./internal-gateway.js";

const TOOL_ACTION_PATH = "/api/internal/mcp/tool-action";
const REQUEST_TIMEOUT_MS = 70_000;

export type McpToolAction =
  | { action: "execute"; command: { toolName: string; arguments: Record<string, unknown>; idempotencyKey?: string; confirmationToken?: string } }
  | { action: "request_confirmation"; command: { toolName: string; arguments: Record<string, unknown> } }
  | { action: "approve_confirmation"; challengeId: string };

/** MCP → Web SaaS Tool 内部调用；签名覆盖原始 body，并使用一次性 nonce 防重放。 */
export function createInternalToolActionClient(options: {
  webApiUrl: string;
  hmacSecret: string;
  fetchImpl?: typeof fetch;
}) {
  const secret = Buffer.from(options.hmacSecret, "utf8");
  if (secret.length < 32) throw new Error("MCP internal gateway HMAC secret must be at least 32 bytes");
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = new URL(TOOL_ACTION_PATH, options.webApiUrl);

  return async (context: McpTenantContext, action: McpToolAction): Promise<unknown> => {
    if (context.expiresAt <= Date.now()) throw new Error("MCP_TENANT_CONTEXT_EXPIRED");
    const body = JSON.stringify({ context, ...action });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(24).toString("base64url");
    const bodyHash = createHash("sha256").update(body, "utf8").digest("hex");
    const canonical = [timestamp, nonce, "POST", TOOL_ACTION_PATH, bodyHash].join("\n");
    const signature = createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-mcp-internal-timestamp": timestamp,
        "x-mcp-internal-nonce": nonce,
        "x-mcp-internal-signature": signature
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = payload && typeof payload === "object" && "error" in payload &&
        typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error : "MCP_TOOL_EXECUTION_DENIED";
      throw new Error(code);
    }
    return payload;
  };
}
