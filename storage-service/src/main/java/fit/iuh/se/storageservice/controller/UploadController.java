package fit.iuh.se.storageservice.controller;

import fit.iuh.se.storageservice.service.S3Service;
import fit.iuh.se.storageservice.service.EvidenceAuthorizationService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;
import java.util.Set;
import java.util.UUID;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import org.springframework.security.core.Authentication;
import org.springframework.security.access.AccessDeniedException;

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
    private final EvidenceAuthorizationService evidenceAuthorizationService;

    public UploadController(S3Service s3Service, EvidenceAuthorizationService evidenceAuthorizationService) {
        this.s3Service = s3Service;
        this.evidenceAuthorizationService = evidenceAuthorizationService;
    }

    /** URL đọc tạm thời cho ảnh bằng chứng lấy/giao hàng (bucket private). */
    @GetMapping("/evidence/view-url")
    public ResponseEntity<Map<String, String>> getEvidenceViewUrl(@RequestParam String fileUrl, Authentication authentication) {
        try {
            evidenceAuthorizationService.requireViewAccess(authentication, fileUrl);
            return ResponseEntity.ok(Map.of("url", s3Service.generateEvidenceViewUrl(fileUrl)));
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    @GetMapping("/enterprise/business-license/presigned-url")
    public ResponseEntity<Map<String, String>> getBusinessLicensePresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String userId,
            Authentication authentication) {
        requireRole(authentication, "ROLE_BUSINESS");
        
        log.info("Request presigned URL for business license: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "business-licenses", authentication.getName());
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/license/presigned-url")
    public ResponseEntity<Map<String, String>> getDriverLicensePresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId,
            Authentication authentication) {
        requireRole(authentication, "ROLE_DRIVER");
        
        log.info("Request presigned URL for driver license: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "driver-licenses", authentication.getName());
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/vehicle-registration/presigned-url")
    public ResponseEntity<Map<String, String>> getVehicleRegistrationPresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId,
            Authentication authentication) {
        requireRole(authentication, "ROLE_DRIVER");
        
        log.info("Request presigned URL for vehicle registration: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "vehicle-registrations", authentication.getName());
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/evidence/pickup/presigned-url")
    @Operation(summary = "Presign pickup evidence upload", description = "Driver bearer token required. Reuse operationId UUID after retry/restart to target one stable S3 object key. PUT the photo to uploadUrl, then send fileUrl to the manifest-stop status endpoint.", security = @SecurityRequirement(name = "bearerAuth"))
    @ApiResponse(responseCode = "200", description = "JSON with uploadUrl (10-minute PUT) and stable fileUrl")
    @ApiResponse(responseCode = "400", description = "Invalid operation ID, driver ID or content type")
    @ApiResponse(responseCode = "401", description = "Missing bearer token")
    @ApiResponse(responseCode = "500", description = "S3 presign failure")
    public ResponseEntity<Map<String, String>> getPickupEvidencePresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId,
            @Parameter(description = "Stable outbox UUID; same value returns the same object key", example = "00000000-0000-4000-8000-000000000002") @RequestParam(required = false) UUID operationId,
            Authentication authentication) {
        
        log.info("Request presigned URL for pickup evidence: {}, contentType: {}", fileName, contentType);
        requireRole(authentication, "ROLE_DRIVER");
        S3Service.PresignedUrlResponse response = operationId == null
                ? s3Service.generatePresignedUrl(fileName, contentType, "evidences/pickup", authentication.getName())
                : s3Service.generateEvidencePresignedUrl(contentType, "pickup", authentication.getName(), operationId);
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/evidence/delivery/presigned-url")
    @Operation(summary = "Presign delivery or return POD upload", description = "Driver bearer token required. Reuse operationId UUID after retry/restart. No uploaded photo is attached to an order until the stop status endpoint accepts fileUrl.", security = @SecurityRequirement(name = "bearerAuth"))
    @ApiResponse(responseCode = "200", description = "JSON with uploadUrl (10-minute PUT) and stable fileUrl")
    @ApiResponse(responseCode = "400", description = "Invalid operation ID, driver ID or content type")
    @ApiResponse(responseCode = "401", description = "Missing bearer token")
    @ApiResponse(responseCode = "500", description = "S3 presign failure")
    public ResponseEntity<Map<String, String>> getDeliveryEvidencePresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId,
            @Parameter(description = "Stable outbox UUID; same value returns the same object key", example = "00000000-0000-4000-8000-000000000002") @RequestParam(required = false) UUID operationId,
            Authentication authentication) {
        
        log.info("Request presigned URL for delivery evidence: {}, contentType: {}", fileName, contentType);
        requireRole(authentication, "ROLE_DRIVER");
        S3Service.PresignedUrlResponse response = operationId == null
                ? s3Service.generatePresignedUrl(fileName, contentType, "evidences/delivery", authentication.getName())
                : s3Service.generateEvidencePresignedUrl(contentType, "delivery", authentication.getName(), operationId);
        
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
            @RequestParam(required = false) String userId,
            Authentication authentication) {

        log.info("Request presigned URL for avatar: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "avatars", authentication.getName());

        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/incident/presigned-url")
    public ResponseEntity<Map<String, String>> getIncidentPresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId,
            Authentication authentication) {
        requireRole(authentication, "ROLE_DRIVER");
        
        log.info("Request presigned URL for incident: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "incidents", authentication.getName());
        
        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    private void requireRole(Authentication authentication, String role) {
        boolean allowed = authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> role.equals(authority.getAuthority()));
        if (!allowed) {
            throw new AccessDeniedException("Required role: " + role.substring("ROLE_".length()));
        }
    }
}
