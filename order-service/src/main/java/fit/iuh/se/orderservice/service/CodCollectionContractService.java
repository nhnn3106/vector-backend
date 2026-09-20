package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.CodCollectionContractResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class CodCollectionContractService {
    private static final Set<ShipmentUnitStatus> COLLECTION_ELIGIBLE_UNIT_STATUSES =
            Set.of(ShipmentUnitStatus.PICKED_UP, ShipmentUnitStatus.IN_TRANSIT);

    private final OrderRepository orderRepository;
    private final ShipmentUnitRepository shipmentUnitRepository;
    private final RestTemplate restTemplate;

    @Value("${fleet-service.url:http://localhost:8082}")
    private String fleetServiceUrl;

    @Value("${app.internal-api-key:}")
    private String internalApiKey;

    @Transactional(readOnly = true)
    public CodCollectionContractResponse resolve(UUID orderId, UUID fleetDriverId) {
        Order order = orderRepository.findById(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + orderId));

        List<ShipmentUnit> driverUnits = shipmentUnitRepository.findByOrderId(orderId).stream()
                .filter(unit -> fleetDriverId.equals(unit.getDriverId()))
                .toList();
        if (driverUnits.isEmpty()) {
            throw new ResourceNotFoundException(
                    "Fleet driver does not own shipment units for order " + orderId);
        }

        UUID driverUserId = resolveDriverUserId(fleetDriverId);
        BigDecimal declaredValue = driverUnits.stream()
                .map(this::declaredValue)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        boolean eligible = "COD".equalsIgnoreCase(order.getPaymentMethod())
                && order.getCustomerId() != null
                && declaredValue.compareTo(BigDecimal.ZERO) > 0
                && driverUnits.stream().anyMatch(unit -> COLLECTION_ELIGIBLE_UNIT_STATUSES.contains(unit.getStatus()))
                && driverUnits.stream().noneMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNING
                        || unit.getStatus() == ShipmentUnitStatus.RETURNED
                        || unit.getStatus() == ShipmentUnitStatus.CANCELED);

        return CodCollectionContractResponse.builder()
                .orderId(order.getId())
                .orderCode(order.getOrderCode())
                .fleetDriverId(fleetDriverId)
                .driverUserId(driverUserId)
                .businessUserId(order.getCustomerId())
                .paymentMethod(order.getPaymentMethod())
                .orderStatus(order.getStatus())
                .declaredValue(declaredValue)
                .collectionEligible(eligible)
                .build();
    }

    private BigDecimal declaredValue(ShipmentUnit unit) {
        return unit.getOrderItem() != null && unit.getOrderItem().getDeclaredValue() != null
                ? unit.getOrderItem().getDeclaredValue()
                : BigDecimal.ZERO;
    }

    private UUID resolveDriverUserId(UUID fleetDriverId) {
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Internal-Api-Key", internalApiKey);
        ResponseEntity<Map> response = restTemplate.exchange(
                fleetServiceUrl + "/api/v1/drivers/" + fleetDriverId,
                HttpMethod.GET,
                new HttpEntity<>(headers),
                Map.class);
        Object userId = response.getBody() != null ? response.getBody().get("userId") : null;
        if (userId == null) {
            throw new IllegalStateException("Fleet driver has no IAM user mapping: " + fleetDriverId);
        }
        return UUID.fromString(userId.toString());
    }
}
