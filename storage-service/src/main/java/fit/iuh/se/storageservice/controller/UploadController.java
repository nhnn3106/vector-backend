package fit.iuh.se.storageservice.controller;

import fit.iuh.se.storageservice.service.S3Service;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;
import java.util.Set;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

@RestController
@RequestMapping("/v1/upload")
public class UploadController {

    private static final Logger log = LoggerFactory.getLogger(UploadController.class);

    /** Giấy phép kinh doanh nộp lúc đăng ký doanh nghiệp bắt buộc phải là PDF. */
    private static final Set<String> ALLOWED_REGISTRATION_CONTENT_TYPES = Set.of(
            "application/pdf");

    private final S3Service s3Service;

    public UploadController(S3Service s3Service) {
        this.s3Service = s3Service;
    }

    /** URL đọc tạm thời cho ảnh bằng chứng lấy/giao hàng (bucket private). */
    @GetMapping("/evidence/view-url")
    public ResponseEntity<Map<String, String>> getEvidenceViewUrl(@RequestParam String fileUrl) {
        try {
            return ResponseEntity.ok(Map.of("url", s3Service.generateEvidenceViewUrl(fileUrl)));
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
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

    /**
     * Giấy phép kinh doanh nộp trong lúc **đăng ký doanh nghiệp**.
     *
     * <p>Đây là endpoint public duy nhất của service: người đăng ký chưa có tài
     * khoản nên không thể có token. Bù lại, bề mặt bị siết hết mức có thể —
     * thư mục cố định, không nhận {@code userId} từ client (key do server sinh),
     * và chỉ chấp nhận vài loại tệp giấy tờ. URL trả về hết hạn sau 10 phút.
     *
     * <p>Đổi lại vẫn còn rủi ro: người lạ có thể xin URL để đẩy tệp rác lên S3.
     * Chấp nhận trong phạm vi đồ án; muốn siết thêm thì đặt rate limit theo IP ở
     * gateway, hoặc đổi luồng thành đăng ký trước rồi mới tải giấy phép bằng
     * token — cách sau cần thêm endpoint gắn URL vào hồ sơ đã tạo.
     */
    @GetMapping("/registration/business-license/presigned-url")
    public ResponseEntity<Map<String, String>> getRegistrationBusinessLicensePresignedUrl(
            @RequestParam String fileName,
            @RequestParam String contentType) {

        String normalizedContentType = contentType == null ? "" : contentType.trim().toLowerCase();
        if (!ALLOWED_REGISTRATION_CONTENT_TYPES.contains(normalizedContentType)) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Giấy phép kinh doanh chỉ nhận file PDF.");
        }

        log.info("Request registration presigned URL, contentType: {}", normalizedContentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(
                fileName, normalizedContentType, "registration/business-licenses", null);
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
