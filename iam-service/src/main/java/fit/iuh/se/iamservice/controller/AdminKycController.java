package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.dto.request.VerifyRequest;
import fit.iuh.se.iamservice.dto.response.DriverKycResponse;
import fit.iuh.se.iamservice.dto.response.EnterpriseKycResponse;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.service.AdminKycService;
import fit.iuh.se.iamservice.service.DocumentExpiry;
import fit.iuh.se.iamservice.service.DriverDocumentExpiryMonitor;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.UUID;

@Slf4j
@RestController
@RequestMapping("/v1/admin/kyc")
@RequiredArgsConstructor
public class AdminKycController {

    private final AdminKycService adminKycService;
    private final DriverDocumentExpiryMonitor driverDocumentExpiryMonitor;

    @GetMapping("/drivers")
    @PreAuthorize("hasAuthority('SUPER_ADMIN')")
    public ResponseEntity<Page<DriverKycResponse>> getDrivers(
            @RequestParam(required = false) VerifyStatus status,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "10") int size) {
        Pageable pageable = PageRequest.of(page, size);
        return ResponseEntity.ok(adminKycService.getDrivers(status, pageable));
    }

    @GetMapping("/enterprises")
    @PreAuthorize("hasAuthority('SUPER_ADMIN')")
    public ResponseEntity<Page<EnterpriseKycResponse>> getEnterprises(
            @RequestParam(required = false) VerifyStatus status,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "10") int size) {
        Pageable pageable = PageRequest.of(page, size);
        return ResponseEntity.ok(adminKycService.getEnterprises(status, pageable));
    }

    @PutMapping("/drivers/{id}/verify")
    @PreAuthorize("hasAuthority('SUPER_ADMIN')")
    public ResponseEntity<DriverKycResponse> verifyDriver(
            @PathVariable UUID id,
            @RequestBody VerifyRequest request,
            Authentication authentication) {
        UUID adminId = extractUserId(authentication);
        return ResponseEntity.ok(adminKycService.verifyDriver(id, request, adminId));
    }

    /**
     * Chạy ngay lượt kiểm hạn GPLX / đăng kiểm (bình thường chạy 7h sáng mỗi
     * ngày): báo tài xế sắp hết hạn, thu hồi KYC tài xế đã hết hạn.
     */
    @PostMapping("/drivers/document-expiry/check")
    @PreAuthorize("hasAuthority('SUPER_ADMIN')")
    public ResponseEntity<DriverDocumentExpiryMonitor.CheckResult> checkDriverDocumentExpiry() {
        return ResponseEntity.ok(driverDocumentExpiryMonitor.checkAll(DocumentExpiry.today()));
    }

    @PutMapping("/enterprises/{id}/verify")
    @PreAuthorize("hasAuthority('SUPER_ADMIN')")
    public ResponseEntity<EnterpriseKycResponse> verifyEnterprise(
            @PathVariable UUID id,
            @RequestBody VerifyRequest request,
            Authentication authentication) {
        UUID adminId = extractUserId(authentication);
        return ResponseEntity.ok(adminKycService.verifyEnterprise(id, request, adminId));
    }

    private UUID extractUserId(Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()) {
            throw new RuntimeException("Unauthorized");
        }
        Object principal = authentication.getPrincipal();
        if (principal instanceof fit.iuh.se.iamservice.security.CustomUserDetails) {
            return ((fit.iuh.se.iamservice.security.CustomUserDetails) principal).getUser().getId();
        } else {
            return UUID.fromString(authentication.getName());
        }
    }
}
