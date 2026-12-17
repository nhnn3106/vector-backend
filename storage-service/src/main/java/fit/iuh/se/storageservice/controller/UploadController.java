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
    private final fit.iuh.se.storageservice.service.DriverPortraitAccessService driverPortraitAccessService;
    private final fit.iuh.se.storageservice.stamp.EvidenceStampService evidenceStampService;

    public UploadController(S3Service s3Service,
                            EvidenceAuthorizationService evidenceAuthorizationService,
                            fit.iuh.se.storageservice.service.DriverPortraitAccessService driverPortraitAccessService,
                            fit.iuh.se.storageservice.stamp.EvidenceStampService evidenceStampService) {
        this.s3Service = s3Service;
        this.evidenceAuthorizationService = evidenceAuthorizationService;
        this.driverPortraitAccessService = driverPortraitAccessService;
        this.evidenceStampService = evidenceStampService;
    }

    /**
     * Link xem ảnh chân dung tài xế. Admin/điều phối xem mọi tài xế; doanh nghiệp phải
     * kèm orderId và tài xế phải đang được gán cho đơn đó (xem DriverPortraitAccessService).
     */
    @GetMapping("/driver-portrait/view-url")
    public ResponseEntity<Map<String, String>> getDriverPortraitViewUrl(
            @RequestParam String driverId,
            @RequestParam(required = false) String orderId,
            @RequestHeader(org.springframework.http.HttpHeaders.AUTHORIZATION) String authorizationHeader) {
        java.util.List<String> roles = org.springframework.security.core.context.SecurityContextHolder.getContext()
                .getAuthentication().getAuthorities().stream()
                .map(org.springframework.security.core.GrantedAuthority::getAuthority)
                .toList();
        String url = driverPortraitAccessService.viewUrl(driverId, orderId, authorizationHeader, roles);
        return ResponseEntity.ok(Map.of("url", url));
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

    /**
     * URL đọc tạm thời cho ảnh giấy tờ KYC (GPLX, đăng kiểm, giấy phép kinh doanh).
     * Chỉ SUPER_ADMIN - giấy tờ cá nhân không được lộ cho tài khoản khác.
     */
    @GetMapping("/kyc/view-url")
    public ResponseEntity<Map<String, String>> getKycDocumentViewUrl(@RequestParam String fileUrl) {
        boolean isAdmin = org.springframework.security.core.context.SecurityContextHolder.getContext()
                .getAuthentication() != null
                && org.springframework.security.core.context.SecurityContextHolder.getContext().getAuthentication()
                .getAuthorities().stream().anyMatch(a -> "ROLE_SUPER_ADMIN".equals(a.getAuthority()));
        if (!isAdmin) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Chỉ quản trị viên được xem giấy tờ KYC");
        }
        try {
            return ResponseEntity.ok(Map.of("url", s3Service.generateKycDocumentViewUrl(fileUrl)));
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    /**
     * Nội dung giấy tờ KYC trả thẳng qua API (chỉ SUPER_ADMIN). Web hiển thị bằng
     * blob URL nên link S3 gốc không xuất hiện trên giao diện hay thanh địa chỉ.
     */
    @GetMapping("/kyc/file")
    public ResponseEntity<byte[]> getKycDocumentFile(@RequestParam String fileUrl) {
        boolean isAdmin = org.springframework.security.core.context.SecurityContextHolder.getContext()
                .getAuthentication() != null
                && org.springframework.security.core.context.SecurityContextHolder.getContext().getAuthentication()
                .getAuthorities().stream().anyMatch(a -> "ROLE_SUPER_ADMIN".equals(a.getAuthority()));
        if (!isAdmin) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Chỉ quản trị viên được xem giấy tờ KYC");
        }
        S3Service.StoredFile file;
        try {
            file = s3Service.readKycDocument(fileUrl);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        } catch (software.amazon.awssdk.services.s3.model.NoSuchKeyException e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Không tìm thấy giấy tờ");
        }
        return ResponseEntity.ok()
                .contentType(org.springframework.http.MediaType.parseMediaType(file.contentType()))
                .header(org.springframework.http.HttpHeaders.CACHE_CONTROL, "private, no-store")
                .header(org.springframework.http.HttpHeaders.CONTENT_DISPOSITION, "inline")
                .header("X-Content-Type-Options", "nosniff")
                .body(file.bytes());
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

    @GetMapping("/driver/portrait/presigned-url")
    public ResponseEntity<Map<String, String>> getDriverPortraitPresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId) {

        log.info("Request presigned URL for driver portrait: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "driver-portraits", driverId);

        return ResponseEntity.ok(Map.of(
                "uploadUrl", response.uploadUrl(),
                "fileUrl", response.fileUrl()
        ));
    }

    @GetMapping("/driver/national-id/presigned-url")
    public ResponseEntity<Map<String, String>> getDriverNationalIdPresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            @RequestParam(required = false) String driverId,
            Authentication authentication) {
        requireRole(authentication, "ROLE_DRIVER");

        log.info("Request presigned URL for driver national ID: {}, contentType: {}", fileName, contentType);
        S3Service.PresignedUrlResponse response = s3Service.generatePresignedUrl(fileName, contentType, "driver-national-ids", authentication.getName());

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

    @PostMapping("/driver/evidence/stamp")
    @Operation(summary = "Stamp pickup/delivery evidence", description = "Driver bearer token required. Call after the PUT to the presigned URL succeeds. Draws capture time, coordinates (location-service), stop address, order/package codes, driver name and plate into the bottom-left corner, stores it next to the original as ...-stamped.jpg and returns that fileUrl. Idempotent per original photo.", security = @SecurityRequirement(name = "bearerAuth"))
    @ApiResponse(responseCode = "200", description = "JSON with the stamped fileUrl")
    @ApiResponse(responseCode = "400", description = "fileUrl is not this driver's original evidence photo")
    @ApiResponse(responseCode = "403", description = "Manifest stop does not belong to this driver")
    @ApiResponse(responseCode = "422", description = "Photo cannot be decoded")
    @ApiResponse(responseCode = "503", description = "Too many photos being stamped or a dependency is down; retry")
    public ResponseEntity<Map<String, String>> stampEvidence(
            @RequestBody fit.iuh.se.storageservice.stamp.EvidenceStampService.StampRequest request,
            @RequestHeader(org.springframework.http.HttpHeaders.AUTHORIZATION) String authorizationHeader,
            Authentication authentication) {
        requireRole(authentication, "ROLE_DRIVER");
        String fileUrl = evidenceStampService.stamp(authentication.getName(), authorizationHeader, request);
        return ResponseEntity.ok(Map.of("fileUrl", fileUrl));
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

    /**
     * Ảnh bằng chứng doanh nghiệp đính kèm khi báo thiếu kiện / bổ sung hồ sơ.
     * Nằm dưới evidences/ (bucket private) nên chỉ xem được qua /evidence/view-url,
     * và order-service chỉ cho chủ đơn + admin xem (EvidenceAccessService).
     */
    @GetMapping("/business/claim-evidence/presigned-url")
    public ResponseEntity<Map<String, String>> getClaimEvidencePresignedUrl(
            @RequestParam String fileName,
            @RequestParam(required = false, defaultValue = "application/octet-stream") String contentType,
            Authentication authentication) {
        requireRole(authentication, "ROLE_BUSINESS");
        if (contentType == null || !contentType.trim().toLowerCase(java.util.Locale.ROOT).startsWith("image/")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Chỉ nhận ảnh JPEG, PNG hoặc WEBP");
        }
        S3Service.PresignedUrlResponse response =
                s3Service.generatePresignedUrl(fileName, contentType, "evidences/claims", authentication.getName());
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
