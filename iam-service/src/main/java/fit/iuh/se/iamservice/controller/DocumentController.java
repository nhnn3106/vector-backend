package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.enums.DocumentType;
import fit.iuh.se.iamservice.service.GeminiDocumentVisionService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * AI-assisted document reading used by the driver-app registration flow
 * (driver's license / vehicle inspection certificate photos). Public, like
 * the rest of {@code /v1/auth/**} registration endpoints, since it runs
 * before a driver account exists.
 */
@Slf4j
@RestController
@RequestMapping("/v1/documents")
public class DocumentController {

    private final GeminiDocumentVisionService visionService;

    public DocumentController(GeminiDocumentVisionService visionService) {
        this.visionService = visionService;
    }

    @PostMapping(value = "/scan", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<AuthResponse> scan(
            @RequestParam("documentType") DocumentType documentType,
            @RequestParam("file") MultipartFile file) {
        log.info("Received document scan request, type: {}, size: {} bytes", documentType, file.getSize());
        AuthResponse response = visionService.scan(documentType, file);
        return ResponseEntity.status(response.getStatus()).body(response);
    }
}
