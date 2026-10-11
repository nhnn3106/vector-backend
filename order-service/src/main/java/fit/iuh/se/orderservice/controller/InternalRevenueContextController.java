package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.*;

/**
 * Thông tin đơn cho sổ doanh thu nền tảng bên payment-service: lúc ghi bù các
 * đơn đã tất toán trước khi có sổ, payment-service chỉ có mã đơn trong bút
 * toán ví, còn doanh nghiệp / phương thức thanh toán / loại dịch vụ nằm ở đây.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/orders/internal/revenue-context")
public class InternalRevenueContextController {

    private static final int MAX_ORDERS = 1000;

    private final OrderRepository orderRepository;

    @PostMapping
    public List<Map<String, Object>> resolve(@RequestBody Map<String, List<String>> body, Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, Set.of("ROLE_INTERNAL"));
        List<UUID> ids = (body == null ? List.<String>of() : body.getOrDefault("orderIds", List.of())).stream()
                .map(InternalRevenueContextController::parseUuid)
                .filter(Objects::nonNull)
                .distinct()
                .limit(MAX_ORDERS)
                .toList();
        List<Map<String, Object>> result = new ArrayList<>();
        for (Order order : orderRepository.findAllById(ids)) {
            Map<String, Object> row = new HashMap<>();
            row.put("orderId", order.getId().toString());
            row.put("orderCode", order.getOrderCode());
            row.put("businessUserId", order.getCustomerId() != null ? order.getCustomerId().toString() : null);
            row.put("paymentMethod", order.getPaymentMethod());
            row.put("serviceType", order.getServiceType() != null ? order.getServiceType().name() : null);
            result.add(row);
        }
        return result;
    }

    private static UUID parseUuid(String value) {
        try {
            return value != null ? UUID.fromString(value.trim()) : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
