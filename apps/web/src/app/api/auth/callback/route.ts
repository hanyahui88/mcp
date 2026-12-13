import { type NextRequest, NextResponse } from "next/server";
import {
  getOidcCallbackErrorDetails,
  type OidcCallbackStage
} from "@/modules/identity/oidc-callback-diagnostics";
import { assertOidcStateMatches, readOidcTransactionCookie } from "@/modules/identity/oidc-provider";
import { withIdentityRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const authorizationError = params.get("error");
  const code = params.get("code");
  const state = params.get("state");
  const cookie = request.cookies.get("mcp_oidc_transaction")?.value;
  let stage: OidcCallbackStage = authorizationError
    ? "authorization_response"
    : "callback_validation";

  try {
    if (authorizationError) {
      // Do not log error_description or other provider-controlled values.
      throw new Error("OIDC_AUTHORIZATION_REJECTED");
    }
    if (!code || !state || !cookie) {
      throw new Error("OIDC_CALLBACK_INVALID");
    }

    const result = await withIdentityRuntime(async ({ oidc, identity, config }) => {
      stage = "transaction_validation";
      const transaction = readOidcTransactionCookie(cookie, config.transactionSecret);
      assertOidcStateMatches(state, transaction.state);

      stage = "token_exchange_and_id_token_verification";
      const claims = await oidc.exchangeAuthorizationCode(code, transaction);

      stage = "identity_and_session_persistence";
      const established = await identity.establishSession(claims);
      return { ...established, transaction, config };
    });

    const response = NextResponse.redirect(new URL(result.transaction.returnTo, request.url));
    response.cookies.set("mcp_session", result.token, {
      httpOnly: true,
      secure: result.config.secureCookies,
      sameSite: "lax",
      path: "/",
      maxAge: result.config.sessionTtlSeconds
    });
    response.cookies.set("mcp_oidc_transaction", "", {
      httpOnly: true,
      secure: result.config.secureCookies,
      sameSite: "lax",
      path: "/api/auth/callback",
      maxAge: 0
    });
    return response;
  } catch (error) {
    console.error(
      "[auth/callback] authentication failed",
      getOidcCallbackErrorDetails(error, stage)
    );
    const response = NextResponse.redirect(
      new URL("/login?error=authentication_failed", request.url)
    );
    response.cookies.set("mcp_oidc_transaction", "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/auth/callback",
      maxAge: 0
    });
    return response;
  }
}
