import { NextRequest, NextResponse } from "next/server";
import { withIdentityRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const token = request.cookies.get("mcp_session")?.value;
  let revoked = true;
  try {
    await withIdentityRuntime(({ identity }) => identity.revokeSession(token));
  } catch {
    // 清除浏览器 Cookie，但不能把数据库撤销失败伪装成成功。
    revoked = false;
  }
  const response = NextResponse.json(
    revoked ? { success: true } : { error: "SESSION_REVOCATION_FAILED" },
    { status: revoked ? 200 : 503 }
  );
  response.cookies.set("mcp_session", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0
  });
  return response;
}
