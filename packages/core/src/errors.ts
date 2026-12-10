/** 领域错误码；不包含 HTTP 状态、框架或传输层细节。 */
export type DomainErrorCode =
  | "INVALID_TENANT_CONTEXT"
  | "TENANT_CONTEXT_EXPIRED";

/** 可安全跨应用识别的领域异常；传输层负责将其映射为稳定 API 错误。 */
export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string
  ) {
    super(message);
    this.name = "DomainError";
  }
}
