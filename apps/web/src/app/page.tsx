import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { withIdentityRuntime } from "@/server/identity";

/** 根路径：已登录进入管理端，未登录进入登录页。 */
export default async function HomePage() {
  const cookieStore = await cookies();
  const session = await withIdentityRuntime(({ identity }) =>
    identity.getSession(cookieStore.get("mcp_session")?.value));
  redirect(session ? "/dashboard" : "/login");
}
