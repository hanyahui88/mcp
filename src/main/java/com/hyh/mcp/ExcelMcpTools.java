package com.hyh.mcp;

import java.io.IOException;
import java.nio.file.Files;

import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Service;

@Service
public class ExcelMcpTools {

    private final WarehouseImportClient warehouseImportClient;
    private final UploadedFileService uploadedFileService;

    public ExcelMcpTools(
            WarehouseImportClient warehouseImportClient,
            UploadedFileService uploadedFileService) {
        this.warehouseImportClient = warehouseImportClient;
        this.uploadedFileService = uploadedFileService;
    }

    @McpTool(description = "将已上传到 MCP 文件上传接口的 Excel 商标数据导入商标仓库。先通过 POST /api/files 上传 Excel 文件并取得 fileId，再调用本工具。工具只接收 fileId，不接收文件内容。")
    public String importTrademarkExcel(
            @ToolParam(description = "通过 MCP 文件上传接口返回的 fileId") String fileId,
            @ToolParam(description = "商标导入类型，例如：中圆商标") String importType) {

        if (fileId == null || fileId.isBlank()) {
            return "导入失败：缺少 fileId，请先上传 Excel 文件。";
        }
        if (importType == null || importType.isBlank()) {
            return "导入失败：缺少商标导入类型。";
        }

        try {
            UploadedFileService.StoredFile file = uploadedFileService.get(fileId);
            byte[] bytes = Files.readAllBytes(file.path());
            return warehouseImportClient.importExcel(file.originalName(), bytes, importType);
        } catch (IllegalArgumentException ex) {
            return "导入失败：" + ex.getMessage();
        } catch (IOException ex) {
            return "导入失败：读取服务端临时文件失败。";
        }
    }
}
