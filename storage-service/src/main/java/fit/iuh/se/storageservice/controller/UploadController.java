package fit.iuh.se.storageservice.controller;

import fit.iuh.se.storageservice.service.S3Service;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@Slf4j
@RestController
@RequestMapping("/v1/upload")
public class UploadController {

    private final S3Service s3Service;

    public UploadController(S3Service s3Service) {
        this.s3Service = s3Service;
    }

    @GetMapping("/presigned-url")
    public ResponseEntity<Map<String, String>> getPresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType) {
        
        log.info("Request presigned URL for file: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType);
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }
}
