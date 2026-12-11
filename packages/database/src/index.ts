export { createDatabase } from "./client.js";
export type { Database, DatabaseConnection } from "./client.js";
export { DatabaseConfigurationError, parseDatabaseConfig } from "./config.js";
export type { DatabaseConfig } from "./config.js";
export { sql } from "drizzle-orm";
export { runMigrations } from "./migrations.js";
export type { MigrationOptions } from "./migrations.js";
export { InvalidTenantContextError, InvalidUserContextError, validateTenantId, withTenantContext, withUserContext, withPlatformAdminContext } from "./tenant-context.js";
export type { TenantTransaction } from "./tenant-context.js";
export {
  assertTenantExists,
  assertTenantMemberExists,
  assertUserExists,
  inspectIdentityTenantIntegrity,
  inspectSaasIntegrity,
  LogicalReferenceNotFoundError
} from "./integrity.js";
export type { OrphanReferenceCount } from "./integrity.js";
export { BusinessConnectionRepository, ToolRepository, TaskRepository, FileRepository, IdempotencyRepository, OutboxRepository, AuditLogRepository, UsageRepository, QuotaRepository, ToolConfirmationRepository, ConnectionCredentialRepository, ModelProviderRepository, McpAuthorizationRepository, McpPrincipalRepository, IdentityRepository, UserSessionRepository, PlatformAdminRepository, TenantRepository } from "./repositories/index.js";
export type { VerifiedOidcIdentity, ResolvedPlatformUser } from "./repositories/identity-repository.js";
export type { TenantMembership } from "./repositories/tenant-repository.js";

export { tasks, taskAttempts, idempotencyRecords, outboxEvents } from "./schema/operations.js";

export { tenants } from "./schema/identity.js";
