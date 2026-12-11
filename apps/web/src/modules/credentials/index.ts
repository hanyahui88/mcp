export {
  CredentialEncryptionError, LocalDevelopmentKeyEncryption,
  decryptCredential, encryptCredential, rewrapCredentialDataKey, CREDENTIAL_ALGORITHM_VERSION
} from "./credential-crypto.js";
export type {
  CredentialKeyContext, EncryptedCredential, KeyEncryptionPort, WrappedDataKey
} from "./credential-crypto.js";
export { CredentialService, CredentialServiceError } from "./credential-service.js";
export type { CredentialScope, CredentialValidationPort } from "./credential-service.js";
export { chooseCredential, CredentialResolutionError } from "./credential-resolver.js";
export type { CredentialCandidate, CredentialFallbackPolicy } from "./credential-resolver.js";
export { ProviderCredentialService } from "./provider-credential-service.js";
export type { ProviderCredentialValidationPort } from "./provider-credential-service.js";
export { ConnectorCredentialValidator, buildCredentialAuthContext } from "./connector-credential-validator.js";

export { OpenBaoTransitAdapter, OpenBaoConfigurationError, parseOpenBaoTransitConfig, createConfiguredKeyEncryption } from "./openbao-transit-adapter.js";
export type { OpenBaoTransitConfig, OpenBaoTransitKeyInfo } from "./openbao-transit-adapter.js";
