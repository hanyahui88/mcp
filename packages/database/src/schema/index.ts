export { externalIdentities, tenantInvitations, tenantMembers, tenants, users } from "./identity.js";

import { externalIdentities, tenantInvitations, tenantMembers, tenants, users } from "./identity.js";

/** Drizzle 数据库 Schema 汇总；供连接层和 Repository 复用。 */
export const schema = { users, externalIdentities, tenants, tenantMembers, tenantInvitations };
