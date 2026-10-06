package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.PublicOrderTrackingResponse;
import fit.iuh.se.orderservice.dto.response.TrackingLinkResponse;
import fit.iuh.se.orderservice.service.OrderTrackingService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Set;
import java.util.UUID;

/**
 * Link theo dõi đơn cho người nhận (không đăng nhập). Tách khỏi OrderController
 * vì đây là endpoint công khai duy nhất của nhóm /orders — SecurityConfig chỉ
 * mở đúng GET /api/v1/orders/track/*, gateway cũng chỉ mở đúng dạng đó.
 */
@Tag(name = "Order tracking", description = "Public recipient tracking link")
@RestController
@RequestMapping("/api/v1/orders")
@RequiredArgsConstructor
public class OrderTrackingController {

    /** Vận hành được lấy link để gửi hộ khi người nhận gọi tổng đài. */
    private static final Set<String> SUPPORT_ROLES = Set.of("ROLE_SUPER_ADMIN", "ROLE_DISPATCHER");

    private final OrderTrackingService orderTrackingService;

    @Operation(summary = "Public order tracking",
            description = "No login. Minimal, privacy-safe view of one order for its recipient, keyed by an unguessable token")
    @GetMapping("/track/{token}")
    public ResponseEntity<ApiResponse<PublicOrderTrackingResponse>> track(@PathVariable String token) {
        return ResponseEntity.ok()
                // Trạng thái đổi liên tục và URL chứa token — không cho proxy/CDN giữ lại.
                .cacheControl(CacheControl.noStore())
                .header("X-Robots-Tag", "noindex, nofollow")
                .header("Referrer-Policy", "no-referrer")
                .body(ApiResponse.success(orderTrackingService.track(token)));
    }

    @Operation(summary = "Get the recipient tracking link of an order",
            description = "Order owner (or SUPER_ADMIN/DISPATCHER) only. Returns the relative path /track/{token}")
    @GetMapping("/{id}/tracking-link")
    public ResponseEntity<ApiResponse<TrackingLinkResponse>> trackingLink(
            @PathVariable UUID id, Authentication authentication) {
        UUID callerId = CallerIdentity.userId(authentication);
        boolean privileged = CallerIdentity.hasAnyRole(authentication, SUPPORT_ROLES);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(orderTrackingService.issueLink(id, callerId, privileged)));
    }
}
