import type { CredentialScope } from "./credential-service.js";

export interface CredentialCandidate {
  id: string;
  credentialScope: CredentialScope;
  status: string;
  expiresAt: Date | null;
}

export type CredentialFallbackPolicy = "user_only" | "user_then_tenant_shared";

export class CredentialResolutionError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "CredentialResolutionError";
  }
}

/** 只允许在个人凭证完全不存在时回退；存在但不可用的个人凭证必须 fail-closed。 */
export function chooseCredential(
  personal: CredentialCandidate | null,
  shared: CredentialCandidate | null,
  policy: CredentialFallbackPolicy,
  now = Date.now()
): CredentialCandidate {
  if (personal) {
    if (personal.status !== "active") throw new CredentialResolutionError("PERSONAL_CREDENTIAL_UNAVAILABLE");
    if (personal.expiresAt && personal.expiresAt.getTime() <= now) {
      throw new CredentialResolutionError("PERSONAL_CREDENTIAL_EXPIRED");
    }
    return personal;
  }
  if (policy !== "user_then_tenant_shared") {
    throw new CredentialResolutionError("CREDENTIAL_NOT_CONFIGURED");
  }
  if (!shared || shared.status !== "active") {
    throw new CredentialResolutionError("CREDENTIAL_NOT_CONFIGURED");
  }
  if (shared.expiresAt && shared.expiresAt.getTime() <= now) {
    throw new CredentialResolutionError("SHARED_CREDENTIAL_EXPIRED");
  }
  return shared;
}
