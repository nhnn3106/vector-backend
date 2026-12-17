package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ParcelClaimRepository;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.orderservice.entities.claim.ParcelClaim;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.Set;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class EvidenceAccessService {

    private static final Set<String> OPERATOR_ROLES = Set.of("SUPER_ADMIN", "ADMIN");

    private final OrderHistoryRepository orderHistoryRepository;
    private final OrderRepository orderRepository;
    private final FleetDriverResolver fleetDriverResolver;
    private final ParcelClaimRepository parcelClaimRepository;
    /** order-service không có bean ObjectMapper: dùng instance riêng như ParcelClaimService. */
    private final ObjectMapper objectMapper = new ObjectMapper();

    public boolean canView(String fileUrl, UUID userId, Set<String> roles) {
        OrderHistory history = orderHistoryRepository.findFirstByEvidenceImageUrl(fileUrl).orElse(null);
        if (history == null) {
            return canViewClaimEvidence(fileUrl, userId, roles);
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

    /**
     * Ảnh doanh nghiệp đính kèm hồ sơ báo thiếu kiện: admin xem mọi hồ sơ, doanh
     * nghiệp chỉ xem hồ sơ của mình.
     */
    private boolean canViewClaimEvidence(String fileUrl, UUID userId, Set<String> roles) {
        boolean operator = roles.stream().anyMatch(OPERATOR_ROLES::contains);
        boolean business = roles.contains("BUSINESS");
        if (!operator && !business) {
            return false;
        }
        return parcelClaimRepository.findByEvidenceUrlsContaining(fileUrl).stream()
                .filter(claim -> evidenceUrls(claim).contains(fileUrl))
                .anyMatch(claim -> operator || userId.equals(claim.getBusinessUserId()));
    }

    private java.util.List<String> evidenceUrls(ParcelClaim claim) {
        if (claim.getEvidenceUrls() == null || claim.getEvidenceUrls().isBlank()) {
            return java.util.List.of();
        }
        try {
            return objectMapper.readValue(claim.getEvidenceUrls(), new TypeReference<java.util.List<String>>() {});
        } catch (Exception e) {
            return java.util.List.of();
        }
    }
}
