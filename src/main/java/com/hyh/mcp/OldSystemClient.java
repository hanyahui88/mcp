package com.hyh.mcp;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class OldSystemClient {

    private final RestTemplate restTemplate;
    private final String oldSystemUrl;

    public OldSystemClient(
            RestTemplate restTemplate,
            @Value("${old-system.base-url}") String oldSystemUrl
    ) {
        this.restTemplate = restTemplate;
        this.oldSystemUrl = oldSystemUrl;
    }

    public ImportResponse createImportTask(
            ExcelMcpTools.ImportRequest request
    ) {
        return restTemplate.postForObject(
                oldSystemUrl + "/internal/excel/import",
                request,
                ImportResponse.class
        );
    }

    public ExcelMcpTools.ImportStatus getImportStatus(
            String taskId
    ) {
        return restTemplate.getForObject(
                oldSystemUrl + "/internal/excel/import/" + taskId,
                ExcelMcpTools.ImportStatus.class
        );
    }
}
