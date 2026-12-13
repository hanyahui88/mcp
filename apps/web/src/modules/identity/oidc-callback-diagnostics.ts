export type OidcCallbackStage =
  | "authorization_response"
  | "callback_validation"
  | "transaction_validation"
  | "token_exchange_and_id_token_verification"
  | "identity_and_session_persistence";

export interface OidcCallbackErrorDetails {
  stage: OidcCallbackStage;
  errorName: string;
  errorCode?: string;
}

const SAFE_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const SAFE_ERROR_CODE = /^[A-Z0-9_]{1,64}$/;

/**
 * Build a log-safe diagnostic record. Error messages are deliberately omitted:
 * protocol and infrastructure messages may contain secrets or personal data.
 */
export function getOidcCallbackErrorDetails(
  error: unknown,
  stage: OidcCallbackStage
): OidcCallbackErrorDetails {
  if (error === null || typeof error !== "object") {
    return { stage, errorName: "UnknownError" };
  }

  const candidate = error as { name?: unknown; code?: unknown };
  const errorName =
    typeof candidate.name === "string" && SAFE_IDENTIFIER.test(candidate.name)
      ? candidate.name
      : "UnknownError";
  const details: OidcCallbackErrorDetails = { stage, errorName };

  if (typeof candidate.code === "string" && SAFE_ERROR_CODE.test(candidate.code)) {
    details.errorCode = candidate.code;
  }

  return details;
}
