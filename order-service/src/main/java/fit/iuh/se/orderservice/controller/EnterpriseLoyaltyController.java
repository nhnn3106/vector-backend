package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.LoyaltyVoucherResponse;
import fit.iuh.se.orderservice.service.EnterpriseLoyaltyService;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import java.util.List;
import java.util.Set;
import java.util.UUID;

@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/enterprise-loyalty/vouchers")
public class EnterpriseLoyaltyController {
    private final EnterpriseLoyaltyService loyalty;

    @GetMapping
    public ApiResponse<List<LoyaltyVoucherResponse>> list(Authentication authentication,
            @RequestParam(required = false) UUID enterpriseId,
            @RequestParam(defaultValue = "ALL") String status,
            @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "50") int size) {
        return ApiResponse.success(loyalty.list(CallerIdentity.userId(authentication), enterpriseId, status,
                Math.max(0, page), boundedSize(size)));
    }

    @GetMapping("/available")
    public ApiResponse<List<LoyaltyVoucherResponse>> available(Authentication authentication,
            @RequestParam(required = false) UUID enterpriseId) {
        return ApiResponse.success(loyalty.list(CallerIdentity.userId(authentication), enterpriseId, "AVAILABLE", 0, 100));
    }

    @GetMapping("/admin")
    public ApiResponse<List<LoyaltyVoucherResponse>> admin(Authentication authentication,
            @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "50") int size) {
        CallerIdentity.requireAnyRole(authentication, Set.of("ROLE_SUPER_ADMIN", "ROLE_DISPATCHER", "ROLE_INTERNAL"));
        return ApiResponse.success(loyalty.adminList(Math.max(0, page), boundedSize(size)));
    }

    private int boundedSize(int size) { return Math.max(1, Math.min(size, 100)); }
}
