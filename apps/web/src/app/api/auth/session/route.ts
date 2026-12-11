import { type NextRequest, NextResponse } from "next/server";
import { withIdentityRuntime } from "@/server/identity";
export const runtime="nodejs";
export async function GET(request:NextRequest){
 try{const s=await withIdentityRuntime(({identity})=>identity.getSession(request.cookies.get("mcp_session")?.value));if(!s)return NextResponse.json({authenticated:false},{status:401,headers:{"cache-control":"no-store"}});
 return NextResponse.json({authenticated:true,user:{id:s.userId,displayName:s.displayName,email:s.emailSnapshot},expiresAt:s.expiresAt.toISOString()},{headers:{"cache-control":"no-store"}})
 }catch{return NextResponse.json({error:"IDENTITY_UNAVAILABLE"},{status:503})}
}
