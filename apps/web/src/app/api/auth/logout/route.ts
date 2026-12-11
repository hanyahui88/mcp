import { type NextRequest, NextResponse } from "next/server";
import { withIdentityRuntime } from "@/server/identity";
export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  const token = request.cookies.get("mcp_session")?.value;
  let revoked = true;
  try { await withIdentityRuntime(({ identity }) => identity.revokeSession(token)); }
  catch { revoked = false; }
  const response = NextResponse.json(
    revoked ? { success: true } : { error: "SESSION_REVOCATION_FAILED" },
    { status: revoked ? 200 : 503, headers: { "cache-control": "no-store" } }
  );
  response.cookies.set("mcp_session", "", {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "lax", path: "/", maxAge: 0
  });
  response.cookies.set("mcp_tenant_id", "", {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "lax", path: "/", maxAge: 0
  });
  return response;
}
