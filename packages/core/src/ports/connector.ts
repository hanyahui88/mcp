import type { TenantContext } from "../tenant-context.js";

/** Connector 支持的 HTTP 方法；执行器不得从模型输入中直接读取方法。 */
export type ConnectorHttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";

/**
 * 已由服务端 Tool/Connection 配置解析出的请求描述。
 * baseUrl、path、method 必须来自可信配置；模型只允许提供经 Schema 校验的业务参数。
 */
export interface ConnectorRequest {
  readonly baseUrl: string;
  readonly path: string;
  readonly method: ConnectorHttpMethod;
  readonly query?: Readonly<Record<string, string | number | boolean | readonly string[]>>;
  /** 非敏感、受白名单约束的业务 Header。禁止 Authorization、Cookie、Host 等字段。 */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly signal?: AbortSignal;
}

/**
 * 仅由服务端 Credential Resolver 在可信执行边界创建。
 * 不得放入 Tool 参数、模型上下文或普通 API DTO。
 */
export interface ConnectorAuthContext {
  readonly headers: Readonly<Record<string, string>>;
}

/** Connector 返回原始字节；上层按已发布 Tool 的响应映射进行解析和脱敏。 */
export interface ConnectorResponse {
  readonly url: string;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** 所有业务系统外部 HTTP 请求必须经过该 Port。 */
export interface Connector {
  request(
    context: TenantContext,
    request: ConnectorRequest,
    auth?: ConnectorAuthContext
  ): Promise<ConnectorResponse>;
}
