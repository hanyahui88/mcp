import { createDatabase, IdentityRepository, TenantRepository, UserSessionRepository } from "@mcp/database";
import { IdentityService } from "@/modules/identity/identity-service";
import { OidcProviderAdapter, parseOidcConfig } from "@/modules/identity/oidc-provider";
import { ConnectionService } from "@/modules/connections/connection-service";
import { SecureHttpConnector } from "../../../../adapters/rest/dist/index.js";

type OidcRuntime = {
  oidc: OidcProviderAdapter;
  config: ReturnType<typeof parseOidcConfig>;
};

let oidcRuntime: OidcRuntime | undefined;
let databaseConnection: ReturnType<typeof createDatabase> | undefined;
let secureConnector: SecureHttpConnector | undefined;

function getOidcRuntime(): OidcRuntime {
  // 延迟初始化：构建阶段不读取密钥或发起外部请求；同一 Web 进程复用 Discovery/JWKS 缓存。
  oidcRuntime ??= (() => {
    const config = parseOidcConfig();
    return { oidc: new OidcProviderAdapter(config), config };
  })();
  return oidcRuntime;
}

function getDatabase() {
  // Web 进程复用数据库连接池；租户模块与身份模块共享同一连接生命周期。
  databaseConnection ??= createDatabase();
  return databaseConnection.db;
}

export async function withOidcProvider<T>(fn: (runtime: OidcRuntime) => Promise<T>): Promise<T> {
  return fn(getOidcRuntime());
}

export async function withIdentityRuntime<T>(
  fn: (runtime: OidcRuntime & { identity: IdentityService }) => Promise<T>
): Promise<T> {
  const { oidc, config } = getOidcRuntime();
  const db = getDatabase();
  return fn({
    oidc,
    config,
    identity: new IdentityService(new IdentityRepository(db), new UserSessionRepository(db), config)
  });
}

/** 身份与租户应用服务共享已初始化的数据库，不向 Route Handler 暴露裸数据库连接。 */
export async function withTenantRuntime<T>(
  fn: (runtime: OidcRuntime & { identity: IdentityService; tenants: TenantRepository }) => Promise<T>
): Promise<T> {
  const { oidc, config } = getOidcRuntime();
  const db = getDatabase();
  return fn({
    oidc,
    config,
    identity: new IdentityService(new IdentityRepository(db), new UserSessionRepository(db), config),
    tenants: new TenantRepository(db)
  });
}


/** Web 连接模块共享数据库池与安全 Connector；连接测试不得自行调用 fetch/HTTP SDK。 */
export async function withConnectionRuntime<T>(
  fn: (runtime: { identity: IdentityService; connections: ConnectionService }) => Promise<T>
): Promise<T> {
  const { config } = getOidcRuntime();
  const db = getDatabase();
  const tenants = new TenantRepository(db);
  secureConnector ??= new SecureHttpConnector();
  return fn({
    identity: new IdentityService(new IdentityRepository(db), new UserSessionRepository(db), config),
    connections: new ConnectionService(db, tenants, secureConnector)
  });
}
