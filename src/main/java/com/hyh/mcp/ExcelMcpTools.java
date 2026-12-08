package com.hyh.mcp;

import java.util.Base64;
import java.util.Locale;

import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class ExcelMcpTools {

    private final WarehouseImportClient warehouseImportClient;
    private final long maxFileSizeBytes;

    public ExcelMcpTools(
            WarehouseImportClient warehouseImportClient,
            @Value("${warehouse.import.max-file-size:20MB}") org.springframework.util.unit.DataSize maxFileSize) {
        this.warehouseImportClient = warehouseImportClient;
        this.maxFileSizeBytes = maxFileSize.toBytes();
    }

    @McpTool(description = "将用户上传的 Excel 商标数据导入商标仓库。用户明确提出导入、上传或批量导入商标时调用。需要传入 Excel 文件名、文件 Base64 内容和导入类型，例如“中圆商标”。")
    public String importTrademarkExcel(
            @ToolParam(description = "用户上传的 Excel 文件名，必须以 .xlsx 或 .xls 结尾") String fileName,
            @ToolParam(description = "Excel 文件原始二进制内容的标准 Base64 编码，不要传文件路径或下载链接") String contentBase64,
            @ToolParam(description = "商标导入类型，例如：中圆商标") String importType) {

        if (fileName == null || fileName.isBlank()) {
            return "导入失败：缺少 Excel 文件名。";
        }
        String lowerName = fileName.toLowerCase(Locale.ROOT);
        if (!lowerName.endsWith(".xlsx") && !lowerName.endsWith(".xls")) {
            return "导入失败：仅支持 .xlsx 和 .xls 格式。";
        }
        if (contentBase64 == null || contentBase64.isBlank()) {
            return "导入失败：Excel 文件内容为空。";
        }
        if (importType == null || importType.isBlank()) {
            return "导入失败：缺少商标导入类型。";
        }

        final byte[] bytes;
        try {
            bytes = Base64.getDecoder().decode(contentBase64);
        } catch (IllegalArgumentException ex) {
            return "导入失败：文件内容不是有效的标准 Base64。";
        }

        if (bytes.length == 0) {
            return "导入失败：Excel 文件内容为空。";
        }
        if (bytes.length > maxFileSizeBytes) {
            return "导入失败：文件大小超过限制（"
                    + org.springframework.util.unit.DataSize.ofBytes(maxFileSizeBytes).toMegabytes()
                    + " MB）。";
        }
        if (!isExcelFile(bytes, lowerName)) {
            return "导入失败：文件内容与 Excel 格式不匹配，请检查文件是否损坏或扩展名是否正确。";
        }

        return warehouseImportClient.importExcel(fileName, bytes, importType);
    }

    private boolean isExcelFile(byte[] bytes, String fileName) {
        if (fileName.endsWith(".xlsx")) {
            return bytes.length >= 4
                    && bytes[0] == 'P' && bytes[1] == 'K'
                    && bytes[2] == 3 && bytes[3] == 4;
        }
        return bytes.length >= 8
                && (bytes[0] & 0xFF) == 0xD0
                && (bytes[1] & 0xFF) == 0xCF
                && (bytes[2] & 0xFF) == 0x11
                && (bytes[3] & 0xFF) == 0xE0
                && (bytes[4] & 0xFF) == 0xA1
                && (bytes[5] & 0xFF) == 0xB1
                && (bytes[6] & 0xFF) == 0x1A
                && (bytes[7] & 0xFF) == 0xE1;
    }
}
