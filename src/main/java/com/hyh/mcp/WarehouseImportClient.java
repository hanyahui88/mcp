package com.hyh.mcp;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Service;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

import java.time.Duration;

@Service
public class WarehouseImportClient {

    private final RestClient restClient;
    private final String batchImportPath;
    private final String fileField;
    private final String typeField;

    public WarehouseImportClient(
            RestClient.Builder builder,
            @Value("${warehouse.api.base-url}") String baseUrl,
            @Value("${warehouse.api.batch-import-path}") String batchImportPath,
            @Value("${warehouse.import.file-field:file}") String fileField,
            @Value("${warehouse.import.type-field:}") String typeField,
            @Value("${warehouse.api.connect-timeout:5s}") Duration connectTimeout,
            @Value("${warehouse.api.read-timeout:10m}") Duration readTimeout) {

        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(connectTimeout);
        requestFactory.setReadTimeout(readTimeout);

        this.restClient = builder
                .baseUrl(baseUrl)
                .requestFactory(requestFactory)
                .build();
        this.batchImportPath = batchImportPath;
        this.fileField = fileField;
        this.typeField = typeField;
    }

    public String importExcel(String fileName, byte[] fileBytes, String importType) {
        ByteArrayResource fileResource = new ByteArrayResource(fileBytes) {
            @Override
            public String getFilename() {
                return fileName;
            }
        };

        MultiValueMap<String, Object> form = new LinkedMultiValueMap<>();
        HttpHeaders fileHeaders = new HttpHeaders();
        fileHeaders.setContentType(MediaType.APPLICATION_OCTET_STREAM);
        form.add(fileField, new HttpEntity<>(fileResource, fileHeaders));

        if (typeField != null && !typeField.isBlank()
                && importType != null && !importType.isBlank()) {
            form.add(typeField, importType);
        }

        try {
            ResponseEntity<String> response = restClient.post()
                    .uri(batchImportPath)
                    .contentType(MediaType.MULTIPART_FORM_DATA)
                    .body(form)
                    .retrieve()
                    .toEntity(String.class);

            return "仓库接口调用成功，HTTP " + response.getStatusCode().value()
                    + "\n后端响应：\n" + response.getBody();
        } catch (RestClientResponseException ex) {
            return "仓库接口返回错误，HTTP " + ex.getStatusCode().value()
                    + "\n错误响应：\n" + ex.getResponseBodyAsString();
        }
    }
}
