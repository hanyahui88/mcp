import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature, type KeyObject } from "node:crypto";
export interface OidcConfig { issuerUrl:string; clientId:string; clientSecret:string; redirectUri:string; transactionSecret:string; sessionTtlSeconds:number; secureCookies:boolean }
interface DiscoveryDocument { issuer:string; authorization_endpoint:string; token_endpoint:string; jwks_uri:string }
export interface OidcTransaction { state:string; nonce:string; codeVerifier:string; issuedAt:number; returnTo:string }
export interface VerifiedIdentityClaims { issuer:string; subject:string; email?:string; emailVerified:boolean; name?:string }
export class OidcProtocolError extends Error { readonly code="OIDC_PROTOCOL_ERROR"; constructor(message:string){super(message);this.name="OidcProtocolError"} }
const b64=(v:Buffer|string)=>Buffer.from(v).toString("base64url");
const hash=(v:string)=>createHash("sha256").update(v).digest();
const equal=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)};
const loopback=(u:URL)=>u.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(u.hostname);
const isSigningJwk=(key:Record<string,unknown>,kid:string)=>key.kid===kid&&key.kty==="RSA"&&(key.use===undefined||key.use==="sig")&&(key.alg===undefined||key.alg==="RS256")&&(key.key_ops===undefined||(Array.isArray(key.key_ops)&&key.key_ops.includes("verify")))&&typeof key.n==="string"&&Buffer.from(key.n,"base64url").length>=256&&typeof key.e==="string";
const safeReturnTo=(value:string):string=>{
 if(!value.startsWith("/")||value.startsWith("//")||value.includes("\\")||value.includes("\0"))return "/";
 try{const target=new URL(value,"https://mcp.invalid");return target.origin==="https://mcp.invalid"?`${target.pathname}${target.search}${target.hash}`:"/"}catch{return "/"}
};

export function parseOidcConfig(env:NodeJS.ProcessEnv=process.env):OidcConfig {
 const prod=env.NODE_ENV==="production"; let issuer:URL|undefined,redirect:URL|undefined;
 try {if(env.OIDC_ISSUER_URL)issuer=new URL(env.OIDC_ISSUER_URL);if(env.OIDC_REDIRECT_URI)redirect=new URL(env.OIDC_REDIRECT_URI)}catch{throw new Error("OIDC issuer or redirect URI is invalid")}
 const clientId=env.OIDC_CLIENT_ID?.trim(),clientSecret=env.OIDC_CLIENT_SECRET,secret=env.OIDC_TRANSACTION_SECRET;
 if(!issuer||(issuer.protocol!=="https:"&&!( !prod&&loopback(issuer)))||issuer.username||issuer.password||issuer.search||issuer.hash)throw new Error("OIDC_ISSUER_URL must be HTTPS (loopback HTTP is development-only)");
 if(!clientId||!clientSecret||!redirect||!secret||Buffer.byteLength(secret)<32)throw new Error("OIDC client configuration is incomplete or transaction secret is too short");
 if(redirect.protocol!=="https:"&&!( !prod&&loopback(redirect)))throw new Error("OIDC_REDIRECT_URI must be HTTPS outside local development");
 if(redirect.username||redirect.password||redirect.hash)throw new Error("OIDC_REDIRECT_URI is invalid");
 const ttl=Number(env.WEB_SESSION_TTL_SECONDS??"28800");if(!Number.isSafeInteger(ttl)||ttl<300||ttl>2592000)throw new Error("WEB_SESSION_TTL_SECONDS must be between 300 and 2592000");
 return {issuerUrl:issuer.toString(),clientId,clientSecret,redirectUri:redirect.toString(),transactionSecret:secret,sessionTtlSeconds:ttl,secureCookies:prod};
}
export function createOidcTransactionCookie(tx:OidcTransaction,secret:string):string {
 const payload=b64(JSON.stringify(tx));return `${payload}.${createHmac("sha256",secret).update(payload).digest("base64url")}`;
}
export function assertOidcStateMatches(received:string,expected:string):void { if(!equal(received,expected))throw new OidcProtocolError("OIDC state mismatch") }
export function readOidcTransactionCookie(value:string,secret:string,now=Date.now()):OidcTransaction {
 const [payload,sig,extra]=value.split(".");if(!payload||!sig||extra)throw new OidcProtocolError("Invalid OIDC transaction cookie");
 const expected=createHmac("sha256",secret).update(payload).digest("base64url");if(!equal(sig,expected))throw new OidcProtocolError("Invalid OIDC transaction signature");
 let v:unknown;try{v=JSON.parse(Buffer.from(payload,"base64url").toString("utf8"))}catch{throw new OidcProtocolError("Invalid OIDC transaction payload")}
 if(!v||typeof v!=="object")throw new OidcProtocolError("Invalid OIDC transaction payload");
 const tx=v as OidcTransaction;
 if(typeof tx.state!=="string"||tx.state.length<32||typeof tx.nonce!=="string"||tx.nonce.length<32||typeof tx.codeVerifier!=="string"||tx.codeVerifier.length<43||!Number.isSafeInteger(tx.issuedAt)||typeof tx.returnTo!=="string"||safeReturnTo(tx.returnTo)!==tx.returnTo||now-tx.issuedAt>600000||tx.issuedAt>now+60000)throw new OidcProtocolError("Expired or invalid OIDC transaction");
 return tx;
}
export class OidcProviderAdapter {
 private discovery?:DiscoveryDocument;private discoveryExpiry=0;private jwks?:{keys:Array<Record<string,unknown>>};private jwksExpiry=0;
 constructor(private config:OidcConfig,private fetcher:typeof fetch=fetch){}
 async createAuthorizationRequest(returnTo="/") {
  const m=await this.getDiscovery();const tx={state:b64(randomBytes(32)),nonce:b64(randomBytes(32)),codeVerifier:b64(randomBytes(48)),issuedAt:Date.now(),returnTo:safeReturnTo(returnTo)};
  const url=new URL(m.authorization_endpoint);url.searchParams.set("response_type","code");url.searchParams.set("client_id",this.config.clientId);url.searchParams.set("redirect_uri",this.config.redirectUri);url.searchParams.set("scope","openid profile email");url.searchParams.set("state",tx.state);url.searchParams.set("nonce",tx.nonce);url.searchParams.set("code_challenge",b64(hash(tx.codeVerifier)));url.searchParams.set("code_challenge_method","S256");
  return {url:url.toString(),transaction:tx};
 }
 async exchangeAuthorizationCode(code:string,tx:OidcTransaction):Promise<VerifiedIdentityClaims>{
  if(!code||code.length>4096)throw new OidcProtocolError("Invalid authorization code");const m=await this.getDiscovery();
  const basic=Buffer.from(`${encodeURIComponent(this.config.clientId)}:${encodeURIComponent(this.config.clientSecret)}`).toString("base64");
  const response=await this.fetcher(m.token_endpoint,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded",authorization:`Basic ${basic}`},body:new URLSearchParams({grant_type:"authorization_code",code,redirect_uri:this.config.redirectUri,code_verifier:tx.codeVerifier}),signal:AbortSignal.timeout(10000),redirect:"error"});
  if(!response.ok)throw new OidcProtocolError("OIDC token endpoint rejected the authorization code");const body=await response.json() as {id_token?:unknown};if(typeof body.id_token!=="string")throw new OidcProtocolError("OIDC token response has no ID Token");return this.verifyIdToken(body.id_token,tx.nonce);
 }
 async verifyIdToken(token:string,nonce:string,now=Math.floor(Date.now()/1000)):Promise<VerifiedIdentityClaims>{
  if(token.length>16384)throw new OidcProtocolError("ID Token is too large");const p=token.split(".");if(p.length!==3||p.some(x=>!x))throw new OidcProtocolError("Malformed ID Token");const [encodedHeader,encodedClaims,encodedSignature]=p;if(!encodedHeader||!encodedClaims||!encodedSignature)throw new OidcProtocolError("Malformed ID Token");let h:Record<string,unknown>,c:Record<string,unknown>;
  let headerValue:unknown;let claimsValue:unknown;try{headerValue=JSON.parse(Buffer.from(encodedHeader,"base64url").toString());claimsValue=JSON.parse(Buffer.from(encodedClaims,"base64url").toString())}catch{throw new OidcProtocolError("Malformed ID Token JSON")}if(!headerValue||typeof headerValue!=="object"||Array.isArray(headerValue)||!claimsValue||typeof claimsValue!=="object"||Array.isArray(claimsValue))throw new OidcProtocolError("Malformed ID Token claims");h=headerValue as Record<string,unknown>;c=claimsValue as Record<string,unknown>
  if(h.alg!=="RS256"||typeof h.kid!=="string"||h.kid.length>256||h.crit!==undefined||(h.typ!==undefined&&h.typ!=="JWT"))throw new OidcProtocolError("Unsupported ID Token signing algorithm or header");
  const keyId=h.kid as string;let keys=await this.getJwks();let jwk=keys.keys.find(k=>isSigningJwk(k,keyId));if(!jwk){this.jwksExpiry=0;keys=await this.getJwks();jwk=keys.keys.find(k=>isSigningJwk(k,keyId))}if(!jwk)throw new OidcProtocolError("ID Token signing key was not found");
  let key:KeyObject;try{key=createPublicKey({key:jwk as import("node:crypto").JsonWebKey,format:"jwk"})}catch{throw new OidcProtocolError("Invalid OIDC signing key")}
  if(!verifySignature("RSA-SHA256",Buffer.from(`${encodedHeader}.${encodedClaims}`),key,Buffer.from(encodedSignature,"base64url")))throw new OidcProtocolError("Invalid ID Token signature");
  const m=await this.getDiscovery();const aud=typeof c.aud==="string"?[c.aud]:Array.isArray(c.aud)&&c.aud.every(x=>typeof x==="string")?c.aud as string[]:[];
  if(c.iss!==m.issuer||!aud.includes(this.config.clientId))throw new OidcProtocolError("ID Token issuer or audience mismatch");
  if((aud.length>1||c.azp!==undefined)&&c.azp!==this.config.clientId)throw new OidcProtocolError("ID Token authorized party mismatch");
  if(typeof c.sub!=="string"||!c.sub||c.sub.length>512)throw new OidcProtocolError("ID Token subject is invalid");
  if(typeof c.exp!=="number"||c.exp<=now||typeof c.iat!=="number"||c.exp<=c.iat||c.iat>now+60||(c.nbf!==undefined&&(typeof c.nbf!=="number"||c.nbf>now+60))||(c.auth_time!==undefined&&typeof c.auth_time!=="number"))throw new OidcProtocolError("ID Token is expired or not yet valid");
  if(typeof c.nonce!=="string"||!equal(c.nonce,nonce))throw new OidcProtocolError("ID Token nonce mismatch");
  if(typeof c.auth_time==="number"&&c.auth_time>now+60)throw new OidcProtocolError("ID Token authentication time is invalid");
  return {issuer:m.issuer,subject:c.sub,...(typeof c.email==="string"?{email:c.email}:{}),emailVerified:c.email_verified===true,...(typeof c.name==="string"?{name:c.name}:{})};
 }
 private async getDiscovery():Promise<DiscoveryDocument>{
  if(this.discovery&&this.discoveryExpiry>Date.now())return this.discovery;const base=this.config.issuerUrl.endsWith("/")?this.config.issuerUrl:`${this.config.issuerUrl}/`;const endpoint=new URL(".well-known/openid-configuration",base);
  const r=await this.fetcher(endpoint,{signal:AbortSignal.timeout(8000),redirect:"error"});if(!r.ok)throw new OidcProtocolError("OIDC discovery request failed");const v=await r.json() as DiscoveryDocument;
  if(v.issuer!==this.config.issuerUrl||!v.authorization_endpoint||!v.token_endpoint||!v.jwks_uri)throw new OidcProtocolError("OIDC discovery metadata is invalid");
  for(const raw of [v.authorization_endpoint,v.token_endpoint,v.jwks_uri]){const u=new URL(raw),i=new URL(this.config.issuerUrl);if((u.protocol!=="https:"&&!(i.protocol==="http:"&&loopback(u)))||u.username||u.password||u.hash)throw new OidcProtocolError("OIDC metadata endpoint must use HTTPS and contain no credentials or fragment")}
  this.discovery=v;this.discoveryExpiry=Date.now()+300000;return v;
 }
 private async getJwks(){if(this.jwks&&this.jwksExpiry>Date.now())return this.jwks;const m=await this.getDiscovery();const r=await this.fetcher(m.jwks_uri,{signal:AbortSignal.timeout(8000),redirect:"error"});if(!r.ok)throw new OidcProtocolError("OIDC JWKS request failed");const v=await r.json() as {keys?:unknown};if(!Array.isArray(v.keys))throw new OidcProtocolError("OIDC JWKS document is invalid");this.jwks={keys:v.keys as Array<Record<string,unknown>>};this.jwksExpiry=Date.now()+300000;return this.jwks}
}
