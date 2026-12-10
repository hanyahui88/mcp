/** 跨应用稳定错误码；不得将内部异常消息直接返回给调用方。 */
export const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  UPSTREAM_ERROR: 502,
  UPSTREAM_TIMEOUT: 504,
  INTERNAL_ERROR: 500
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export class ApplicationError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, string | number | boolean>
  ) {
    super(message);
    this.name = "ApplicationError";
  }

  get statusCode(): number {
    return ERROR_STATUS[this.code];
  }
}

export interface ErrorResponse {
  code: ErrorCode;
  message: string;
  requestId: string;
  details?: Record<string, string | number | boolean>;
}

export function toErrorResponse(error: unknown, requestId: string): {
  statusCode: number;
  body: ErrorResponse;
} {
  if (error instanceof ApplicationError) {
    return {
      statusCode: error.statusCode,
      body: {
        code: error.code,
        message: error.message,
        requestId,
        ...(error.details ? { details: error.details } : {})
      }
    };
  }
  return {
    statusCode: ERROR_STATUS.INTERNAL_ERROR,
    body: {
      code: "INTERNAL_ERROR",
      message: "服务内部错误，请稍后重试。",
      requestId
    }
  };
}
