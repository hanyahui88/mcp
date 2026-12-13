import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AdminShell } from "@/components/layout/admin-shell";
import { AppProviders } from "@/components/layout/app-providers";
import { visibleNavigation } from "@/modules/authorization/navigation";
import { withIdentityRuntime, withTenantRuntime } from "@/server/identity";

/** 受保护管理端布局：服务端解析会话与当前租户角色，再渲染体验层导航。 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const cookieStore = await cookies();
  const session = await withIdentityRuntime(({ identity }) =>
    identity.getSession(cookieStore.get("mcp_session")?.value));
  if (!session) redirect("/login");

  const tenantId = cookieStore.get("mcp_tenant_id")?.value;
  const memberships = await withTenantRuntime(({ tenants }) => tenants.listForUser(session.userId));
  const current = tenantId
    ? memberships.find((membership) =>
        membership.tenantId === tenantId &&
        membership.tenantStatus === "active" &&
        membership.membershipStatus === "active"
      )
    : memberships.find((membership) =>
        membership.tenantStatus === "active" && membership.membershipStatus === "active"
      );
  return (
    <AppProviders>
      <AdminShell
        items={visibleNavigation(current?.role ?? null)}
        user={{ displayName: session.displayName, email: session.emailSnapshot }}
        tenant={current ? { name: current.tenantName, role: current.role } : null}
      >
        {children}
      </AdminShell>
    </AppProviders>
  );
}
