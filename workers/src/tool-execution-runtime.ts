import { createDatabase, McpPrincipalRepository, TenantRepository } from "@mcp/database";
import { SecureHttpConnector } from "../../adapters/rest/dist/index.js";
import { CredentialService } from "../../apps/web/src/modules/credentials/credential-service.js";
import { ConnectorCredentialValidator } from "../../apps/web/src/modules/credentials/connector-credential-validator.js";
import { createConfiguredKeyEncryption } from "../../apps/web/src/modules/credentials/openbao-transit-adapter.js";
import { ToolExecutionService } from "../../apps/web/src/modules/tools/execution/tool-execution-service.js";
import { ToolExecutionConfirmationService } from "../../apps/web/src/modules/tools/execution/tool-execution-confirmation-service.js";

/**
 * Worker 与 Web 使用相同的 ToolExecutionService、凭证解析、确认消费和 Connector。
 * 此模块只负责进程组合，不从任务载荷接受密钥、Base URL 或用户可伪造的身份字段。
 */
export async function createWorkerToolExecutionRuntime() {
  const database = createDatabase();
  const tenants = new TenantRepository(database.db);
  const connector = new SecureHttpConnector();

  // 生产必须配置 OpenBao Transit；OpenBao 不可用/封存/ACL 不足时拒绝启动，不降级到本地密钥。
  const keyEncryption = await createConfiguredKeyEncryption();
  const confirmations = new ToolExecutionConfirmationService(database.db, tenants);
  const credentials = new CredentialService(
    database.db,
    tenants,
    keyEncryption,
    new ConnectorCredentialValidator(connector)
  );
  const toolExecution = new ToolExecutionService(
    database.db,
    tenants,
    credentials,
    connector,
    confirmations
  );

  const mcpPrincipals = new McpPrincipalRepository(database.db);
  return Object.freeze({ database, tenants, mcpPrincipals, connector, keyEncryption, confirmations, credentials, toolExecution });
}
