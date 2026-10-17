package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.request.PromotionCampaignRequest;
import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.LoyaltyVoucherResponse;
import fit.iuh.se.orderservice.dto.response.PromotionCampaignResponse;
import fit.iuh.se.orderservice.service.EnterpriseLoyaltyService;
import fit.iuh.se.orderservice.service.promotion.PromotionCampaignService;
import fit.iuh.se.orderservice.service.promotion.PromotionIssuer;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Admin quản lý chương trình khuyến mãi. Đặt dưới /api/v1/enterprise-loyalty
 * vì gateway đã chuyển tiền tố này sang order-service.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/enterprise-loyalty/admin/promotions")
public class AdminPromotionController {
    private static final Set<String> READ_ROLES = Set.of("ROLE_SUPER_ADMIN", "ROLE_DISPATCHER", "ROLE_INTERNAL");
    private static final Set<String> WRITE_ROLES = Set.of("ROLE_SUPER_ADMIN");

    private final PromotionCampaignService campaigns;
    private final EnterpriseLoyaltyService loyalty;

    @GetMapping
    public ApiResponse<List<PromotionCampaignResponse>> list(Authentication authentication,
            @RequestParam(defaultValue = "ALL") String status) {
        CallerIdentity.requireAnyRole(authentication, READ_ROLES);
        return ApiResponse.success(campaigns.list(status));
    }

    @PostMapping
    public ApiResponse<PromotionCampaignResponse> create(Authentication authentication,
            @RequestBody PromotionCampaignRequest request) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        return ApiResponse.success(campaigns.create(request, CallerIdentity.userId(authentication)));
    }

    @PostMapping("/preview")
    public ApiResponse<PromotionIssuer.Preview> previewDraft(Authentication authentication,
            @RequestBody PromotionCampaignRequest request) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        return ApiResponse.success(campaigns.preview(request));
    }

    @GetMapping("/{id}")
    public ApiResponse<PromotionCampaignResponse> get(Authentication authentication, @PathVariable UUID id) {
        CallerIdentity.requireAnyRole(authentication, READ_ROLES);
        return ApiResponse.success(campaigns.get(id));
    }

    @GetMapping("/{id}/vouchers")
    public ApiResponse<List<LoyaltyVoucherResponse>> vouchers(Authentication authentication, @PathVariable UUID id,
            @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "50") int size) {
        CallerIdentity.requireAnyRole(authentication, READ_ROLES);
        return ApiResponse.success(loyalty.campaignVouchers(id, Math.max(0, page), Math.max(1, Math.min(size, 100))));
    }

    @PutMapping("/{id}")
    public ApiResponse<PromotionCampaignResponse> update(Authentication authentication, @PathVariable UUID id,
            @RequestBody PromotionCampaignRequest request) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        return ApiResponse.success(campaigns.update(id, request));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(Authentication authentication, @PathVariable UUID id) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        campaigns.delete(id);
        return ApiResponse.success(null);
    }

    @PostMapping("/{id}/preview")
    public ApiResponse<PromotionIssuer.Preview> preview(Authentication authentication, @PathVariable UUID id) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        return ApiResponse.success(campaigns.preview(id));
    }

    @PostMapping("/{id}/activate")
    public ApiResponse<PromotionCampaignResponse> activate(Authentication authentication, @PathVariable UUID id) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        return ApiResponse.success(campaigns.activate(id));
    }

    @PostMapping("/{id}/pause")
    public ApiResponse<PromotionCampaignResponse> pause(Authentication authentication, @PathVariable UUID id) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        return ApiResponse.success(campaigns.pause(id));
    }

    @PostMapping("/{id}/end")
    public ApiResponse<PromotionCampaignResponse> end(Authentication authentication, @PathVariable UUID id) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        return ApiResponse.success(campaigns.end(id));
    }

    @PostMapping("/{id}/grant")
    public ApiResponse<PromotionIssuer.GrantResult> grant(Authentication authentication, @PathVariable UUID id) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        return ApiResponse.success(campaigns.grant(id));
    }

    @PostMapping("/vouchers/{voucherId}/revoke")
    public ApiResponse<Void> revoke(Authentication authentication, @PathVariable UUID voucherId) {
        CallerIdentity.requireAnyRole(authentication, WRITE_ROLES);
        campaigns.revokeVoucher(voucherId, CallerIdentity.userId(authentication));
        return ApiResponse.success(null);
    }
}
