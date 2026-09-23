package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.DriverTierResponse;
import fit.iuh.se.orderservice.dto.response.EnterpriseTierResponse;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.service.FleetDriverResolver;
import fit.iuh.se.orderservice.service.TierService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Set;
import java.util.UUID;

@Tag(name = "Membership tiers", description = "Hạng thành viên của tài xế và doanh nghiệp")
@RestController
@RequestMapping("/api/v1/tiers")
@RequiredArgsConstructor
public class TierController {
    private static final Set<String> OPERATOR_ROLES = Set.of("ROLE_SUPER_ADMIN", "ROLE_DISPATCHER", "ROLE_INTERNAL");
    private static final Set<String> RECOMPUTE_ROLES = Set.of("ROLE_SUPER_ADMIN", "ROLE_INTERNAL");

    private final TierService tierService;
    private final TierProperties tierProperties;
    private final FleetDriverResolver fleetDriverResolver;

    @Operation(summary = "Hạng của tài xế đang đăng nhập")
    @GetMapping("/drivers/me")
    public ResponseEntity<ApiResponse<DriverTierResponse>> myDriverTier(Authentication authentication) {
        UUID fleetDriverId = fleetDriverResolver.resolveFleetDriverId(CallerIdentity.userId(authentication));
        return ResponseEntity.ok(ApiResponse.success(tierService.driverTier(fleetDriverId)));
    }

    @Operation(summary = "Hạng của nhiều tài xế (điều phối / admin)")
    @GetMapping("/drivers")
    public ResponseEntity<ApiResponse<List<DriverTierResponse>>> driverTiers(
            @RequestParam List<UUID> ids,
            Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, OPERATOR_ROLES);
        if (ids.size() > 500) {
            throw new BadRequestException("Tối đa 500 tài xế mỗi lần.");
        }
        return ResponseEntity.ok(ApiResponse.success(tierService.driverTiers(ids)));
    }

    @Operation(summary = "Hạng của doanh nghiệp đang đăng nhập")
    @GetMapping("/enterprises/me")
    public ResponseEntity<ApiResponse<EnterpriseTierResponse>> myEnterpriseTier(Authentication authentication) {
        return ResponseEntity.ok(ApiResponse.success(
                tierService.enterpriseTierByOwner(CallerIdentity.userId(authentication))));
    }

    @Operation(summary = "Bảng ngưỡng và quyền lợi của các hạng")
    @GetMapping("/config")
    public ResponseEntity<ApiResponse<TierProperties>> config() {
        return ResponseEntity.ok(ApiResponse.success(tierProperties));
    }

    @Operation(summary = "Xét lại hạng ngay (không chờ lịch hàng tuần)")
    @PostMapping("/recompute")
    public ResponseEntity<ApiResponse<TierService.RecomputeSummary>> recompute(Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, RECOMPUTE_ROLES);
        return ResponseEntity.ok(ApiResponse.success("Đã xét lại hạng", tierService.recomputeAll()));
    }
}
