import { assertTenantContextActive, type TenantContext } from "@mcp/core";
import type { ModelProvider } from "../../../../../adapters/model-providers/dist/index.js";
import type { ProviderRuntimeConfig } from "./provider-contracts";
import { createRuntimeProvider } from "./provider-runtime-factory";

export interface ProviderCredentialMetadata {
  readonly credentialId: string;
  readonly scope: string;
  readonly config: ProviderRuntimeConfig;
}

/**
 * BYOK 凭证读取端口。
 *
 * 实现必须依据可信 TenantContext 选择个人或租户共享 Key，并保证个人 Key
 * 失效时不回退；Key 明文只在回调期间存在，回调结束后由实现清零。
 */
export interface ProviderCredentialReader {
  withResolvedProviderCredentialForContext<T>(
    context: TenantContext,
    providerConfigId: string | null,
    callback: (secret: Buffer, metadata: ProviderCredentialMetadata) => Promise<T>
  ): Promise<T>;
}

export interface ProviderRuntimeMetadata {
  readonly credentialId: string;
  readonly scope: string;
  readonly provider: string;
  readonly model: string;
}

/**
 * Runtime Provider 入口。
 *
 * 先解析配置和短时 Key，再创建适配器；适配器只持有凭证 Buffer 的引用。
 * CredentialReader 在回调结束（包括异常）后清零 Buffer，因此即使调用方保留
 * Provider 实例，也无法在凭证作用域结束后继续使用原始 Key。
 */
export class ProviderRuntimeService {
  constructor(private readonly credentials: ProviderCredentialReader) {}

  async withProvider<T>(
    context: TenantContext,
    providerConfigId: string | null,
    callback: (provider: ModelProvider, metadata: ProviderRuntimeMetadata) => Promise<T>
  ): Promise<T> {
    assertTenantContextActive(context);
    return this.credentials.withResolvedProviderCredentialForContext(
      context,
      providerConfigId,
      (secret, metadata) => callback(
        createRuntimeProvider(metadata.config, secret),
        {
          credentialId: metadata.credentialId,
          scope: metadata.scope,
          provider: metadata.config.provider,
          model: metadata.config.model
        }
      )
    );
  }
}