package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.SlaPolicyProperties;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.ShipmentUnitSlaSnapshot;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.enums.SlaStatus;
import fit.iuh.se.orderservice.repositories.ShipmentUnitSlaSnapshotRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDateTime;

@Service
@RequiredArgsConstructor
public class SlaSnapshotService {
    private final SlaPolicyProperties properties;
    private final ShipmentUnitSlaSnapshotRepository repository;

    public long calculateDurationSeconds(ServiceType serviceType, long routeEstimateSeconds) {
        if (routeEstimateSeconds < 0) {
            throw new IllegalArgumentException("routeEstimateSeconds must not be negative");
        }
        SlaPolicyProperties.Tier tier = properties.tier(serviceType);
        return BigDecimal.valueOf(routeEstimateSeconds)
                .multiply(tier.getRouteMultiplier())
                .add(BigDecimal.valueOf(tier.getFixedBufferSeconds()))
                .setScale(0, RoundingMode.CEILING)
                .longValueExact();
    }

    /** Existing snapshots win: a later live ETA can never rewrite the promised deadline. */
    @Transactional
    public ShipmentUnitSlaSnapshot createIfAbsent(
            ShipmentUnit shipmentUnit,
            ServiceType serviceType,
            LocalDateTime pickupCompletedAt,
            long routeEstimateSeconds,
            String routeEstimateSource,
            LocalDateTime routeEstimateCalculatedAt
    ) {
        if (shipmentUnit == null || shipmentUnit.getId() == null) {
            throw new IllegalArgumentException("A persisted shipment unit is required");
        }
        if (serviceType == null || pickupCompletedAt == null || routeEstimateCalculatedAt == null) {
            throw new IllegalArgumentException("SLA snapshot inputs must not be null");
        }
        if (routeEstimateSource == null || routeEstimateSource.isBlank()) {
            throw new IllegalArgumentException("routeEstimateSource must not be blank");
        }
        return repository.findByShipmentUnitId(shipmentUnit.getId())
                .orElseGet(() -> persistSnapshot(
                        shipmentUnit,
                        serviceType,
                        pickupCompletedAt,
                        routeEstimateSeconds,
                        routeEstimateSource.trim(),
                        routeEstimateCalculatedAt));
    }

    private ShipmentUnitSlaSnapshot persistSnapshot(
            ShipmentUnit shipmentUnit,
            ServiceType serviceType,
            LocalDateTime pickupCompletedAt,
            long routeEstimateSeconds,
            String routeEstimateSource,
            LocalDateTime routeEstimateCalculatedAt
    ) {
        SlaPolicyProperties.Tier tier = properties.tier(serviceType);
        long durationSeconds = calculateDurationSeconds(serviceType, routeEstimateSeconds);
        LocalDateTime deadline = pickupCompletedAt.plusSeconds(durationSeconds);
        ShipmentUnitSlaSnapshot snapshot = ShipmentUnitSlaSnapshot.builder()
                .shipmentUnit(shipmentUnit)
                .slaPolicyVersion(properties.getPolicyVersion())
                .serviceType(serviceType)
                .slaStartRule(properties.getStartRule())
                .slaStartAt(pickupCompletedAt)
                .routeEstimateSeconds(routeEstimateSeconds)
                .routeEstimateSource(routeEstimateSource)
                .routeEstimateCalculatedAt(routeEstimateCalculatedAt)
                .routeMultiplier(tier.getRouteMultiplier())
                .fixedBufferSeconds(tier.getFixedBufferSeconds())
                .slaDurationSeconds(durationSeconds)
                .slaDeadlineAt(deadline)
                .gracePeriodSeconds(tier.getGracePeriodSeconds())
                .effectiveDeadlineAt(deadline)
                .effectiveOnTimeDeadline(deadline.plusSeconds(tier.getGracePeriodSeconds()))
                .slaStatus(SlaStatus.RUNNING)
                .build();
        try {
            return repository.saveAndFlush(snapshot);
        } catch (DataIntegrityViolationException concurrentInsert) {
            return repository.findByShipmentUnitId(shipmentUnit.getId()).orElseThrow(() -> concurrentInsert);
        }
    }
}
