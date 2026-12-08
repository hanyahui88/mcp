package com.hyh.mcp;

import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Service;

@Service
public class BasicMcpTools {

    @McpTool(description = "检查商标仓库 MCP 服务是否正常运行")
    public String ping() {
        return "商标仓库 MCP 服务运行正常";
    }
}
