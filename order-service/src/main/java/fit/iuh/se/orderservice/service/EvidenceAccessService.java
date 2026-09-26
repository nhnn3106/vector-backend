package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.Set;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class EvidenceAccessService {

    private static final Set<String> OPERATOR_ROLES = Set.of("SUPER_ADMIN", "ADMIN", "DISPATCHER");

    private final OrderHistoryRepository orderHistoryRepository;
    private final OrderRepository orderRepository;
    private final FleetDriverResolver fleetDriverResolver;

    public boolean canView(String fileUrl, UUID userId, Set<String> roles) {
        OrderHistory history = orderHistoryRepository.findFirstByEvidenceImageUrl(fileUrl).orElse(null);
        if (history == null) {
            return false;
        }
        if (roles.stream().anyMatch(OPERATOR_ROLES::contains)) {
            return true;
        }

        var order = orderRepository.findById(history.getOrderId()).orElse(null);
        if (order == null) {
            return false;
        }
        if (roles.contains("BUSINESS") && userId.equals(order.getCustomerId())) {
            return true;
        }
        if (roles.contains("DRIVER") && history.getDriverId() != null) {
            return history.getDriverId().equals(fleetDriverResolver.resolveFleetDriverId(userId));
        }
        return false;
    }
}
