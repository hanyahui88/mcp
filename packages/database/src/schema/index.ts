export { externalIdentities, platformAdmins, tenantInvitations, tenantMembers, tenants, users, userSessions } from "./identity.js";
export { businessConnections, connectionCredentials, userCredentialBindings, modelProviderConfigs, modelProviderCredentials, tools, toolVersions, toolPublications, platformToolNamespaces, mcpClients, oauthAuthorizations, mcpInternalRequestNonces } from "./saas.js";
export { toolConfirmationChallenges } from "./tool-confirmations.js";

import { externalIdentities, platformAdmins, tenantInvitations, tenantMembers, tenants, users, userSessions } from "./identity.js";
import { businessConnections, connectionCredentials, userCredentialBindings, modelProviderConfigs, modelProviderCredentials, tools, toolVersions, toolPublications, platformToolNamespaces, mcpClients, oauthAuthorizations, mcpInternalRequestNonces } from "./saas.js";
import { toolConfirmationChallenges } from "./tool-confirmations.js";
export { tasks, taskAttempts, storedFiles, idempotencyRecords, outboxEvents, auditLogs, usageRecords, quotaPolicies } from "./operations.js";
import { tasks, taskAttempts, storedFiles, idempotencyRecords, outboxEvents, auditLogs, usageRecords, quotaPolicies } from "./operations.js";

/** Drizzle 数据库 Schema 汇总；供连接层和 Repository 复用。 */
export const schema = {
  users, externalIdentities, platformAdmins, tenants, tenantMembers, tenantInvitations, userSessions,
  businessConnections, connectionCredentials, userCredentialBindings,
  modelProviderConfigs, modelProviderCredentials, tools, toolVersions,
  toolPublications, platformToolNamespaces, mcpClients, oauthAuthorizations, mcpInternalRequestNonces,
  tasks, taskAttempts, storedFiles, idempotencyRecords, outboxEvents, auditLogs, usageRecords, quotaPolicies,
  toolConfirmationChallenges
};
