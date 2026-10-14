package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.service.EnterpriseOwnershipResolver;
import fit.iuh.se.orderservice.service.promotion.PromotionIssuer;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

/** Doanh nghiệp xem tiến độ của mình trong các chương trình khuyến mãi đang chạy. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/enterprise-loyalty/promotions")
public class EnterprisePromotionController {
    private final PromotionIssuer issuer;
    private final EnterpriseOwnershipResolver ownershipResolver;

    @GetMapping("/progress")
    public ApiResponse<List<PromotionIssuer.Progress>> progress(Authentication authentication,
            @RequestParam UUID enterpriseId,
            @RequestHeader(value = HttpHeaders.AUTHORIZATION, required = false) String authorization) {
        UUID caller = CallerIdentity.userId(authentication);
        if (!caller.equals(ownershipResolver.resolveOwnerUserId(enterpriseId, authorization))) {
            throw new ForbiddenException("Bạn không sở hữu doanh nghiệp này.");
        }
        return ApiResponse.success(issuer.progress(enterpriseId));
    }
}
