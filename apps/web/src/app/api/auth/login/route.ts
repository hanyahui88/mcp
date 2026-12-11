import { NextRequest,NextResponse } from "next/server";
import { createOidcTransactionCookie } from "@/modules/identity/oidc-provider";
import { withIdentityRuntime } from "@/server/identity";
export const runtime="nodejs";
export async function GET(request:NextRequest){
 try{const returnTo=request.nextUrl.searchParams.get("returnTo")??"/";const r=await withIdentityRuntime(async({oidc,config})=>({...await oidc.createAuthorizationRequest(returnTo),config}));
 const response=NextResponse.redirect(r.url);response.cookies.set("mcp_oidc_transaction",createOidcTransactionCookie(r.transaction,r.config.transactionSecret),{httpOnly:true,secure:r.config.secureCookies,sameSite:"lax",path:"/api/auth/callback",maxAge:600});return response
 }catch{return NextResponse.redirect(new URL("/login?error=identity_unavailable",request.url))}
}
