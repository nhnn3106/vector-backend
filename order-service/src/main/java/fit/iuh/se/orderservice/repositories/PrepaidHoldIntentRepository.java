package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.PrepaidHoldIntent;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface PrepaidHoldIntentRepository extends JpaRepository<PrepaidHoldIntent, UUID> {

    @org.springframework.data.jpa.repository.Query(value = """
            SELECT operation_id FROM prepaid_hold_intents
            WHERE status IN ('PENDING', 'FAILED_RETRYABLE')
              AND (next_attempt_at IS NULL OR next_attempt_at <= CURRENT_TIMESTAMP)
            ORDER BY next_attempt_at NULLS FIRST, created_at LIMIT :batchSize
            """, nativeQuery = true)
    java.util.List<UUID> findDueIds(@org.springframework.data.repository.query.Param("batchSize") int batchSize);

    Optional<PrepaidHoldIntent> findByOrderId(UUID orderId);

    Optional<PrepaidHoldIntent> findByCreateIdempotencyKey(UUID createIdempotencyKey);
}
