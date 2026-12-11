import { createHash, randomBytes } from "node:crypto";
import type { IdentityRepository, UserSessionRepository, VerifiedOidcIdentity } from "@mcp/database";
import type { OidcConfig } from "./oidc-provider.js";
export interface PlatformSession {sessionId:string;userId:string;issuer:string;subject:string;displayName:string;emailSnapshot:string|null;expiresAt:Date;scopes?:readonly string[];clientId?:string;authorizationId?:string}
const tokenHash=(token:string)=>createHash("sha256").update(token).digest();
export class IdentityService {
 constructor(private identities:IdentityRepository,private sessions:UserSessionRepository,private config:OidcConfig){}
 async findExistingPlatformIdentity(issuer:string,subject:string){return this.identities.findActiveUserByExternalIdentity(issuer,subject)}
 async establishSession(identity:VerifiedOidcIdentity){
  const user=await this.identities.resolveVerifiedIdentity(identity);const token=randomBytes(32).toString("base64url");const expiresAt=new Date(Date.now()+this.config.sessionTtlSeconds*1000);
  const row=await this.sessions.create({userId:user.userId,tokenHash:tokenHash(token),issuer:user.issuer,subject:user.subject,expiresAt});
  return {token,session:{sessionId:row.id,userId:user.userId,issuer:user.issuer,subject:user.subject,displayName:user.displayName,emailSnapshot:user.emailSnapshot,expiresAt:row.expiresAt}};
 }
 async getSession(token:string|null|undefined):Promise<PlatformSession|null>{
  if(!token||token.length<32||token.length>128)return null;const row=await this.sessions.findActive(tokenHash(token));if(!row)return null;
  return {sessionId:row.id,userId:row.userId,issuer:row.issuer,subject:row.subject,displayName:row.displayName,emailSnapshot:row.emailSnapshot,expiresAt:row.expiresAt};
 }
 async revokeSession(token:string|null|undefined){if(!token||token.length<32||token.length>128)return;await this.sessions.revoke(tokenHash(token))}
}
