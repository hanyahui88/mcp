import { AsyncLocalStorage } from "node:async_hooks";
import type { McpTenantContext } from "./internal-gateway.js";

const tenantContextStorage = new AsyncLocalStorage<McpTenantContext>();

/** 在当前 MCP HTTP 请求的异步调用链内暴露 Web 已验证的 TenantContext。 */
export function runWithMcpTenantContext<T>(context: McpTenantContext | undefined, callback: () => T): T {
  return context ? tenantContextStorage.run(context, callback) : callback();
}

export function getMcpTenantContext(): McpTenantContext | undefined {
  return tenantContextStorage.getStore();
}
