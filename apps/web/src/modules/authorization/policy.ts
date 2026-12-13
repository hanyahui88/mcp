/** 服务端授权策略；前端隐藏按钮不构成授权。 */
export type TenantRole = "owner" | "admin" | "member";

export type TenantAction =
  | "tenant.read" | "tenant.update" | "tenant.delete" | "tenant.transfer_owner"
  | "member.read" | "member.invite" | "member.manage"
  | "connection.read" | "connection.manage"
  | "credential.read" | "credential.manage_shared"
  | "tool.read" | "tool.manage"
  | "provider.read" | "provider.manage"
  | "skill.read" | "skill.manage"
  | "task.read" | "task.create" | "task.cancel"
  | "file.read" | "file.upload" | "file.delete"
  | "audit.read" | "usage.read" | "mcp_client.read" | "mcp_client.manage";

const OWNER_ONLY = new Set<TenantAction>(["tenant.delete", "tenant.transfer_owner"]);
const MANAGE_ACTIONS = new Set<TenantAction>([
  "tenant.update", "member.invite", "member.manage",
  "connection.manage", "credential.manage_shared",
  "tool.manage", "provider.manage", "skill.manage", "audit.read", "usage.read",
  "mcp_client.manage"
]);
const MEMBER_ACTIONS = new Set<TenantAction>([
  "tenant.read", "member.read", "connection.read", "credential.read",
  "tool.read", "provider.read", "skill.read", "task.read", "task.create",
  "task.cancel", "file.read", "file.upload", "file.delete", "mcp_client.read"
]);

export class AuthorizationPolicyError extends Error {
  constructor(readonly code: string, readonly status: number, message: string = code) {
    super(message);
    this.name = "AuthorizationPolicyError";
  }
}

/** 角色 × 动作矩阵；资源归属（例如只能取消自己的任务）由应用服务继续校验。 */
export function tenantActionAllowed(role: TenantRole, action: TenantAction): boolean {
  if (role === "owner") return true;
  if (role === "admin") return !OWNER_ONLY.has(action) && (MANAGE_ACTIONS.has(action) || MEMBER_ACTIONS.has(action));
  return MEMBER_ACTIONS.has(action);
}

export function assertTenantAction(role: TenantRole, action: TenantAction): void {
  if (!tenantActionAllowed(role, action)) {
    throw new AuthorizationPolicyError("AUTHORIZATION_DENIED", 403, "当前租户角色不允许该操作");
  }
}

/** Platform Admin 只管理平台级资源，不自动获得租户业务凭证访问权。 */
export function assertPlatformAdmin(isActive: boolean): void {
  if (!isActive) throw new AuthorizationPolicyError("PLATFORM_ADMIN_REQUIRED", 403, "需要有效平台管理员授权");
}

export type McpToolAction = "list" | "call";

/** MCP Scope 与工具发现/执行分离；发现不代表调用授权。 */
export function requiredMcpScope(action: McpToolAction): "tools:read" | "tools:call" {
  return action === "list" ? "tools:read" : "tools:call";
}

export function hasMcpScope(scopes: readonly string[], action: McpToolAction): boolean {
  return scopes.includes(requiredMcpScope(action));
}

/** 工具可发现的前提是已发布；执行授权仍需 Scope、租户成员和目标业务系统校验。 */
export function canDiscoverTool(tool: { status: string; ownerScope: string; tenantId: string | null }, tenantId: string): boolean {
  return tool.status === "published" &&
    (tool.ownerScope === "platform" || (tool.ownerScope === "tenant" && tool.tenantId === tenantId));
}

export function canExecuteTool(input: {
  status: string; ownerScope: string; tenantId: string | null;
  tenantIdContext: string; scopes: readonly string[];
}): boolean {
  return canDiscoverTool({ status: input.status, ownerScope: input.ownerScope, tenantId: input.tenantId },
    input.tenantIdContext) && hasMcpScope(input.scopes, "call");
}