import type { ConnectorAuthContext, ConnectorResponse, TenantContext } from "@mcp/core";
import type { RestToolExecutionConfig } from "../../../../../../adapters/rest/src/rest-tool-adapter.js";

/** Adapter 输入只含平台解析后的执行配置与已校验业务参数，不接受调用方提供的 URL/凭证。 */
export interface ToolAdapterInput {
  context: TenantContext;
  baseUrl: string;
  config: RestToolExecutionConfig & { adapterKey?: string };
  arguments: Readonly<Record<string, unknown>>;
  auth?: ConnectorAuthContext;
  connectionTimeoutMs: number;
  signal?: AbortSignal;
}

export interface ToolAdapterHandler {
  execute(input: ToolAdapterInput): Promise<ConnectorResponse>;
}

/** 运行时 Adapter Registry；key 必须来自已发布版本的受信执行配置。 */
export class ToolAdapterRegistry {
  private readonly handlers = new Map<string, ToolAdapterHandler>();

  register(key: string, handler: ToolAdapterHandler): this {
    if (!/^[a-z][a-z0-9-]{1,63}$/.test(key)) throw new Error("TOOL_ADAPTER_KEY_INVALID");
    if (this.handlers.has(key)) throw new Error("TOOL_ADAPTER_ALREADY_REGISTERED");
    this.handlers.set(key, handler);
    return this;
  }

  has(key: string): boolean {
    return this.handlers.has(key);
  }

  execute(key: string, input: ToolAdapterInput): Promise<ConnectorResponse> {
    const handler = this.handlers.get(key);
    if (!handler) throw new Error("TOOL_ADAPTER_NOT_REGISTERED");
    return handler.execute(input);
  }

  list(): readonly string[] {
    return Object.freeze([...this.handlers.keys()].sort());
  }
}
