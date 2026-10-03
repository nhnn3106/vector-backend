package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.FailedDeliveryAttempt;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface FailedDeliveryAttemptRepository extends JpaRepository<FailedDeliveryAttempt, UUID> {
    Optional<FailedDeliveryAttempt> findByIdempotencyKey(String idempotencyKey);

    Optional<FailedDeliveryAttempt> findFirstByShipmentUnitIdAndDeliveryCycleIdAndCountsTowardAttemptLimitTrueOrderByAttemptNumberDesc(
            UUID shipmentUnitId,
            UUID deliveryCycleId);
}
