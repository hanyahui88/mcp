export { externalIdentities, platformAdmins, tenantInvitations, tenantMembers, tenants, users, userSessions } from "./identity.js";
export { businessConnections, connectionCredentials, userCredentialBindings, modelProviderConfigs, modelProviderCredentials, tools, toolVersions, toolPublications, platformToolNamespaces, mcpClients, oauthAuthorizations, toolExecutionConfirmations, skills, skillVersions } from "./saas.js";

import { externalIdentities, platformAdmins, tenantInvitations, tenantMembers, tenants, users, userSessions } from "./identity.js";
import { businessConnections, connectionCredentials, userCredentialBindings, modelProviderConfigs, modelProviderCredentials, tools, toolVersions, toolPublications, platformToolNamespaces, mcpClients, oauthAuthorizations, toolExecutionConfirmations, skills, skillVersions } from "./saas.js";
export { tasks, taskAttempts, storedFiles, idempotencyRecords, outboxEvents, openapiImports, auditLogs, platformAuditLogs, usageRecords, quotaPolicies } from "./operations.js";
import { tasks, taskAttempts, storedFiles, idempotencyRecords, outboxEvents, openapiImports, auditLogs, platformAuditLogs, usageRecords, quotaPolicies } from "./operations.js";

/** Drizzle 数据库 Schema 汇总；供连接层和 Repository 复用。 */
export const schema = {
  users, externalIdentities, platformAdmins, tenants, tenantMembers, tenantInvitations, userSessions,
  businessConnections, connectionCredentials, userCredentialBindings,
  modelProviderConfigs, modelProviderCredentials, tools, toolVersions,
  toolPublications, platformToolNamespaces, mcpClients, oauthAuthorizations, toolExecutionConfirmations, skills, skillVersions,
  tasks, taskAttempts, storedFiles, idempotencyRecords, outboxEvents, openapiImports, auditLogs, platformAuditLogs, usageRecords, quotaPolicies
};
