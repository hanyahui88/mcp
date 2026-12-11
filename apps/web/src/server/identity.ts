import { createDatabase, IdentityRepository, UserSessionRepository } from "@mcp/database";
import { IdentityService } from "@/modules/identity/identity-service";
import { OidcProviderAdapter, parseOidcConfig } from "@/modules/identity/oidc-provider";

export async function withOidcProvider<T>(
  fn: (runtime: { oidc: OidcProviderAdapter; config: ReturnType<typeof parseOidcConfig> }) => Promise<T>
): Promise<T> {
  const config = parseOidcConfig();
  return fn({ oidc: new OidcProviderAdapter(config), config });
}

export async function withIdentityRuntime<T>(
  fn: (runtime: { oidc: OidcProviderAdapter; identity: IdentityService; config: ReturnType<typeof parseOidcConfig> }) => Promise<T>
): Promise<T> {
  return withOidcProvider(async ({ oidc, config }) => {
    const database = createDatabase();
    try {
      return await fn({ oidc, identity: new IdentityService(
        new IdentityRepository(database.db), new UserSessionRepository(database.db), config
      ), config });
    } finally { await database.close(); }
  });
}
