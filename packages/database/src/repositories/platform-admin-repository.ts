import { and, eq } from "drizzle-orm";
import type { Database } from "../client.js";
import { platformAdmins, users } from "../schema/index.js";
import { withUserContext } from "../tenant-context.js";

/** 平台管理员授权记录；应用层只读，授予/撤销由受控运维流程执行。 */
export class PlatformAdminRepository {
  constructor(private readonly database: Database) {}

  async isActive(userId: string): Promise<boolean> {
    return withUserContext(this.database, userId, async (transaction) => {
      const [record] = await transaction.select({ userId: platformAdmins.userId })
        .from(platformAdmins)
        .innerJoin(users, eq(users.id, platformAdmins.userId))
        .where(and(
          eq(platformAdmins.userId, userId),
          eq(platformAdmins.status, "active"),
          eq(users.status, "active")
        ))
        .limit(1);
      return Boolean(record);
    });
  }
}
