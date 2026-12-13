import { tenantActionAllowed, type TenantAction, type TenantRole } from "./policy";

/** 管理端导航键；与 API 模块一一对应，便于权限过滤和测试。 */
export type NavigationKey =
  | "dashboard" | "tenants" | "connections" | "providers" | "tools"
  | "skills" | "tasks" | "mcp-clients" | "audit" | "usage";

export interface NavigationItem {
  readonly key: NavigationKey;
  readonly label: string;
  readonly href: string;
  readonly action: TenantAction | null;
}

export const NAVIGATION_ITEMS: readonly NavigationItem[] = [
  { key: "dashboard", label: "概览", href: "/dashboard", action: "tenant.read" },
  { key: "tenants", label: "租户与成员", href: "/tenants", action: "member.read" },
  { key: "connections", label: "业务连接", href: "/connections", action: "connection.read" },
  { key: "providers", label: "模型 Provider", href: "/providers", action: "provider.read" },
  { key: "tools", label: "工具与 OpenAPI", href: "/tools", action: "tool.read" },
  { key: "skills", label: "Skills", href: "/skills", action: "skill.read" },
  { key: "tasks", label: "任务", href: "/tasks", action: "task.read" },
  { key: "mcp-clients", label: "MCP 客户端", href: "/mcp-clients", action: "mcp_client.read" },
  { key: "audit", label: "审计", href: "/audit", action: "audit.read" },
  { key: "usage", label: "用量", href: "/usage", action: "usage.read" }
];

/** 前端只做体验过滤；每个 API 仍必须在服务端重新授权。 */
export function visibleNavigation(role: TenantRole | null): NavigationItem[] {
  if (!role) return NAVIGATION_ITEMS.filter((item) => item.key === "dashboard");
  return NAVIGATION_ITEMS.filter((item) => item.action === null || tenantActionAllowed(role, item.action));
}

/** 从 pathname 匹配导航项，子路由归属其一级模块。 */
export function activeNavigationKey(pathname: string): NavigationKey | undefined {
  return NAVIGATION_ITEMS.find((item) =>
    pathname === item.href || pathname.startsWith(`${item.href}/`))?.key;
}