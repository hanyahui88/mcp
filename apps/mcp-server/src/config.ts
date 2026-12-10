import { parseMcpServerConfig } from "@mcp/config";

/** 启动时一次性解析并校验配置；业务模块只读取不可变配置对象。 */
export const config = parseMcpServerConfig();
