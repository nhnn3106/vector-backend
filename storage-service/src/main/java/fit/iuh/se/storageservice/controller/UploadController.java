package fit.iuh.se.storageservice.controller;

import fit.iuh.se.storageservice.service.S3Service;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

@RestController
@RequestMapping("/v1/upload")
public class UploadController {

    private static final Logger log = LoggerFactory.getLogger(UploadController.class);

    private final S3Service s3Service;

    public UploadController(S3Service s3Service) {
        this.s3Service = s3Service;
    }

    @GetMapping("/enterprise/business-license/presigned-url")
    public ResponseEntity<Map<String, String>> getBusinessLicensePresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String userId) {
        
        log.info("Request presigned URL for business license: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "business-licenses", userId);
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/license/presigned-url")
    public ResponseEntity<Map<String, String>> getDriverLicensePresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId) {
        
        log.info("Request presigned URL for driver license: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "driver-licenses", driverId);
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/vehicle-registration/presigned-url")
    public ResponseEntity<Map<String, String>> getVehicleRegistrationPresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId) {
        
        log.info("Request presigned URL for vehicle registration: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "vehicle-registrations", driverId);
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/evidence/pickup/presigned-url")
    public ResponseEntity<Map<String, String>> getPickupEvidencePresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId) {
        
        log.info("Request presigned URL for pickup evidence: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "evidences/pickup", driverId);
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/evidence/delivery/presigned-url")
    public ResponseEntity<Map<String, String>> getDeliveryEvidencePresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId) {
        
        log.info("Request presigned URL for delivery evidence: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "evidences/delivery", driverId);
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/account/avatar/presigned-url")
    public ResponseEntity<Map<String, String>> getAvatarPresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String userId) {

        log.info("Request presigned URL for avatar: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "avatars", userId);

        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/incident/presigned-url")
    public ResponseEntity<Map<String, String>> getIncidentPresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId) {
        
        log.info("Request presigned URL for incident: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "incidents", driverId);
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }
}
