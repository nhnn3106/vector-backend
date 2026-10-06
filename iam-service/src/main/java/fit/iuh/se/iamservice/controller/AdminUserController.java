package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.dto.request.AdminAccountLockRequest;
import fit.iuh.se.iamservice.dto.response.AdminUserDetailResponse;
import fit.iuh.se.iamservice.dto.response.AdminUserSummaryResponse;
import fit.iuh.se.iamservice.enums.AdminAccountStatus;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.service.AdminUserService;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.UUID;

/**
 * Quản lý tài khoản doanh nghiệp / tài xế / nhân sự cho web admin (/admin/users).
 * Chỉ SUPER_ADMIN - giống trang duyệt KYC (AdminKycController). Gateway định tuyến
 * /api/v1/admin/users/** sang đây (xem proxy.middleware.ts).
 */
@RestController
@RequestMapping("/v1/admin/users")
@RequiredArgsConstructor
public class AdminUserController {

    private static final int MAX_PAGE_SIZE = 100;

    private final AdminUserService adminUserService;

    @GetMapping
    @PreAuthorize("hasAuthority('SUPER_ADMIN')")
    public ResponseEntity<Page<AdminUserSummaryResponse>> searchUsers(
            @RequestParam(required = false) String q,
            @RequestParam(required = false) List<RoleType> role,
            @RequestParam(required = false) AdminAccountStatus status,
            @RequestParam(required = false) VerifyStatus kycStatus,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        PageRequest pageable = PageRequest.of(Math.max(page, 0), Math.min(Math.max(size, 1), MAX_PAGE_SIZE),
                Sort.by(Sort.Direction.DESC, "createdAt"));
        return ResponseEntity.ok(adminUserService.searchUsers(q, role, status, kycStatus, pageable));
    }

    @GetMapping("/{id}")
    @PreAuthorize("hasAuthority('SUPER_ADMIN')")
    public ResponseEntity<AdminUserDetailResponse> getUser(@PathVariable UUID id) {
        return ResponseEntity.ok(adminUserService.getUser(id));
    }

    @PostMapping("/{id}/lock")
    @PreAuthorize("hasAuthority('SUPER_ADMIN')")
    public ResponseEntity<AdminUserDetailResponse> lockUser(
            @PathVariable UUID id,
            @RequestBody(required = false) AdminAccountLockRequest request,
            Authentication authentication) {
        return ResponseEntity.ok(adminUserService.lockUser(id, request, currentUserId(authentication)));
    }

    @PostMapping("/{id}/unlock")
    @PreAuthorize("hasAuthority('SUPER_ADMIN')")
    public ResponseEntity<AdminUserDetailResponse> unlockUser(
            @PathVariable UUID id,
            @RequestBody(required = false) AdminAccountLockRequest request,
            Authentication authentication) {
        return ResponseEntity.ok(adminUserService.unlockUser(id, request, currentUserId(authentication)));
    }

    /** JwtAuthenticationFilter đặt principal = UUID của người gọi (claim sub). */
    private UUID currentUserId(Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Chưa xác thực.");
        }
        Object principal = authentication.getPrincipal();
        if (principal instanceof UUID userId) {
            return userId;
        }
        if (principal instanceof fit.iuh.se.iamservice.security.CustomUserDetails details) {
            return details.getUser().getId();
        }
        return UUID.fromString(authentication.getName());
    }
}
