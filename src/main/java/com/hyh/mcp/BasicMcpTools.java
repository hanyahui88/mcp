package com.hyh.mcp;

import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.stereotype.Service;

@Service
public class BasicMcpTools {

    @McpTool(description = "检查 MCP 服务是否正常")
    public String ping() {
        return "MCP 网关运行正常";
    }
}
