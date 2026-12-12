import type { ProviderCredentialValidationPort } from "../credentials/provider-credential-service";
import { createRuntimeProvider } from "./provider-runtime-factory";

/**
 * 通过一次最小模型请求验证 BYOK Key。
 *
 * 只传递固定 ping 文本和极小的输出上限，不包含业务数据；任何失败都返回
 * invalid，使调用方 fail-closed，不把上游异常内容写入日志或响应。
 */
export class ProviderCredentialValidator implements ProviderCredentialValidationPort {
  async validate(input: {
    provider: string;
    model: string;
    baseUrl: string | null;
    secret: Buffer;
    timeoutMs: number;
  }): Promise<{ valid: boolean }> {
    const timeoutMs = Math.min(Math.max(input.timeoutMs, 1000), 30_000);
    try {
      const provider = createRuntimeProvider({
        provider: input.provider,
        model: input.model,
        baseUrl: input.baseUrl,
        timeoutMs,
        maxOutputTokens: 16
      }, input.secret.toString("utf8"));
      await provider.generate({
        messages: [{ role: "user", content: "ping" }],
        tools: [],
        signal: AbortSignal.timeout(timeoutMs)
      });
      return { valid: true };
    } catch {
      return { valid: false };
    }
  }
}