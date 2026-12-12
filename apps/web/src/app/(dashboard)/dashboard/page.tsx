import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { withIdentityRuntime, withTenantRuntime } from "@/server/identity";
import { DashboardView } from "./dashboard-view";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const cookieStore = await cookies();
  const session = await withIdentityRuntime(({ identity }) =>
    identity.getSession(cookieStore.get("mcp_session")?.value));
  if (!session) redirect("/login");
  const tenantId = cookieStore.get("mcp_tenant_id")?.value;
  const memberships = await withTenantRuntime(({ tenants }) => tenants.listForUser(session.userId));
  const current = tenantId
    ? memberships.find((membership) => membership.tenantId === tenantId)
    : memberships[0];
  return (
    <DashboardView
      displayName={session.displayName}
      tenantName={current?.tenantName ?? null}
      role={current?.role ?? null}
      tenantCount={memberships.length}
    />
  );
}
