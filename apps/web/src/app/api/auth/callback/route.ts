import { type NextRequest, NextResponse } from "next/server";
import { assertOidcStateMatches, readOidcTransactionCookie } from "@/modules/identity/oidc-provider";
import { withIdentityRuntime } from "@/server/identity";
export const runtime="nodejs";
export async function GET(request:NextRequest){
 const code=request.nextUrl.searchParams.get("code"),state=request.nextUrl.searchParams.get("state"),cookie=request.cookies.get("mcp_oidc_transaction")?.value;
 try{if(!code||!state||!cookie)throw new Error("OIDC_CALLBACK_INVALID");
 const r=await withIdentityRuntime(async({oidc,identity,config})=>{const tx=readOidcTransactionCookie(cookie,config.transactionSecret);assertOidcStateMatches(state,tx.state);const claims=await oidc.exchangeAuthorizationCode(code,tx);const established=await identity.establishSession(claims);return {...established,tx,config}});
 const response=NextResponse.redirect(new URL(r.tx.returnTo,request.url));response.cookies.set("mcp_session",r.token,{httpOnly:true,secure:r.config.secureCookies,sameSite:"lax",path:"/",maxAge:r.config.sessionTtlSeconds});response.cookies.set("mcp_oidc_transaction","",{httpOnly:true,secure:r.config.secureCookies,sameSite:"lax",path:"/api/auth/callback",maxAge:0});return response
 }catch{const response=NextResponse.redirect(new URL("/login?error=authentication_failed",request.url));response.cookies.set("mcp_oidc_transaction","",{httpOnly:true,secure:process.env.NODE_ENV==="production",sameSite:"lax",path:"/api/auth/callback",maxAge:0});return response}
}
