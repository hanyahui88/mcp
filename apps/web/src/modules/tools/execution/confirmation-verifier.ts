import type { ToolConfirmationRequest, ToolConfirmationVerifier } from "./execution-types";

/**
 * 默认确认策略：没有确认交互能力的入口一律拒绝。
 *
 * MCP Server 和自动化 Worker 默认使用该实现；管理端或 Runtime 只有在能够验证
 * 服务端确认记录时才能注入更强的 ConfirmationVerifier。
 */
export class DenyAllConfirmationVerifier implements ToolConfirmationVerifier {
  async verify(_request: ToolConfirmationRequest): Promise<boolean> {
    return false;
  }
}