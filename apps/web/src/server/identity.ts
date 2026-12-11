import { createDatabase, IdentityRepository, UserSessionRepository } from "@mcp/database";
import { IdentityService } from "@/modules/identity/identity-service";
import { OidcProviderAdapter, parseOidcConfig } from "@/modules/identity/oidc-provider";

type OidcRuntime = {
  oidc: OidcProviderAdapter;
  config: ReturnType<typeof parseOidcConfig>;
};

let oidcRuntime: OidcRuntime | undefined;
let databaseConnection: ReturnType<typeof createDatabase> | undefined;

function getOidcRuntime(): OidcRuntime {
  // 延迟初始化：构建阶段不读取密钥或发起外部请求；同一 Web 进程复用 Discovery/JWKS 缓存。
  oidcRuntime ??= (() => {
    const config = parseOidcConfig();
    return { oidc: new OidcProviderAdapter(config), config };
  })();
  return oidcRuntime;
}

export async function withOidcProvider<T>(fn: (runtime: OidcRuntime) => Promise<T>): Promise<T> {
  return fn(getOidcRuntime());
}

export async function withIdentityRuntime<T>(
  fn: (runtime: OidcRuntime & { identity: IdentityService }) => Promise<T>
): Promise<T> {
  const { oidc, config } = getOidcRuntime();
  // 数据库连接池按 Web 进程惰性复用，避免每个 HTTP 请求反复创建/销毁连接池。
  databaseConnection ??= createDatabase();
  return fn({
    oidc,
    config,
    identity: new IdentityService(
      new IdentityRepository(databaseConnection.db),
      new UserSessionRepository(databaseConnection.db),
      config
    )
  });
}
