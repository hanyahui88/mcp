import { NextRequest,NextResponse } from "next/server";
import { withIdentityRuntime } from "@/server/identity";
export const runtime="nodejs";
export async function POST(request:NextRequest){
 const token=request.cookies.get("mcp_session")?.value;
 try{await withIdentityRuntime(({identity})=>identity.revokeSession(token))}catch{/* cookie 仍清除；服务端错误由监控发现 */}
 const response=NextResponse.json({success:true});response.cookies.set("mcp_session","",{httpOnly:true,secure:process.env.NODE_ENV==="production",sameSite:"lax",path:"/",maxAge:0});return response
}
