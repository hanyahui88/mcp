package com.hyh.mcp;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

@Service
public class UploadedFileService {

    private final Path storageDirectory;
    private final long maxFileSizeBytes;
    private final Duration fileTtl;
    private final Map<String, StoredFile> files = new ConcurrentHashMap<>();

    public UploadedFileService(
            @Value("${warehouse.import.storage-directory:./data/uploads}") String storageDirectory,
            @Value("${warehouse.import.max-file-size:20MB}") org.springframework.util.unit.DataSize maxFileSize,
            @Value("${warehouse.import.file-ttl:2h}") Duration fileTtl) {
        this.storageDirectory = Path.of(storageDirectory).toAbsolutePath().normalize();
        this.maxFileSizeBytes = maxFileSize.toBytes();
        this.fileTtl = fileTtl;
    }

    public UploadResult store(MultipartFile upload) throws IOException {
        cleanupExpiredFiles();
        if (upload == null || upload.isEmpty()) {
            throw new IllegalArgumentException("上传文件不能为空。");
        }
        String originalName = upload.getOriginalFilename();
        if (originalName == null || originalName.isBlank()) {
            throw new IllegalArgumentException("缺少文件名。");
        }
        String lowerName = originalName.toLowerCase(Locale.ROOT);
        if (!lowerName.endsWith(".xlsx") && !lowerName.endsWith(".xls")) {
            throw new IllegalArgumentException("仅支持 .xlsx 和 .xls 格式。");
        }
        if (upload.getSize() > maxFileSizeBytes) {
            throw new IllegalArgumentException("文件大小超过限制（"
                    + org.springframework.util.unit.DataSize.ofBytes(maxFileSizeBytes).toMegabytes()
                    + " MB）。");
        }

        byte[] header = upload.getBytes();
        if (!isExcelFile(header, lowerName)) {
            throw new IllegalArgumentException("文件内容与 Excel 格式不匹配，文件可能已损坏。");
        }

        Files.createDirectories(storageDirectory);
        String fileId = UUID.randomUUID().toString();
        Path storedPath = storageDirectory.resolve(fileId + (lowerName.endsWith(".xlsx") ? ".xlsx" : ".xls"));
        upload.transferTo(storedPath);
        Instant expiresAt = Instant.now().plus(fileTtl);
        files.put(fileId, new StoredFile(originalName, storedPath, expiresAt));
        return new UploadResult(fileId, originalName, upload.getSize(), expiresAt.toString());
    }

    public StoredFile get(String fileId) {
        cleanupExpiredFiles();
        StoredFile file = files.get(fileId);
        if (file == null) {
            throw new IllegalArgumentException("文件不存在或已过期，请重新上传。");
        }
        return file;
    }

    @Scheduled(fixedDelayString = "${warehouse.import.cleanup-interval:10m}")
    public void cleanupExpiredFiles() {
        Instant now = Instant.now();
        files.forEach((id, file) -> {
            if (!file.expiresAt().isAfter(now) && files.remove(id, file)) {
                try {
                    Files.deleteIfExists(file.path());
                } catch (IOException ignored) {
                    // A later cleanup pass can retry deletion.
                }
            }
        });
    }

    private boolean isExcelFile(byte[] bytes, String fileName) {
        if (fileName.endsWith(".xlsx")) {
            return bytes.length >= 4 && bytes[0] == 'P' && bytes[1] == 'K'
                    && bytes[2] == 3 && bytes[3] == 4;
        }
        return bytes.length >= 8
                && (bytes[0] & 0xFF) == 0xD0 && (bytes[1] & 0xFF) == 0xCF
                && (bytes[2] & 0xFF) == 0x11 && (bytes[3] & 0xFF) == 0xE0
                && (bytes[4] & 0xFF) == 0xA1 && (bytes[5] & 0xFF) == 0xB1
                && (bytes[6] & 0xFF) == 0x1A && (bytes[7] & 0xFF) == 0xE1;
    }

    public record StoredFile(String originalName, Path path, Instant expiresAt) {}
    public record UploadResult(String fileId, String fileName, long sizeBytes, String expiresAt) {}
}
