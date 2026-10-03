package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.enums.CancellationInitiatorType;
import fit.iuh.se.orderservice.enums.CancellationReason;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

/** Atomically claims an operation key without a check-then-insert race. */
@Service
@RequiredArgsConstructor
public class CancellationRequestClaimService {
    private final JdbcTemplate jdbcTemplate;

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void claim(
            UUID requestId,
            UUID operationKey,
            String fingerprint,
            UUID orderId,
            CancellationReason reasonCode,
            String reasonNote,
            CancellationPolicyService.ActorContext actor
    ) {
        jdbcTemplate.update("""
                INSERT INTO cancellation_requests
                    (id, operation_key, request_fingerprint, order_id, reason_code, reason_note,
                     initiator_type, initiator_user_id, policy_version, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ON CONFLICT (operation_key) DO NOTHING
                """,
                requestId, operationKey, fingerprint, orderId, reasonCode.name(), reasonNote,
                actor.initiatorType().name(), actor.userId(), CancellationPolicyService.POLICY_VERSION);
    }
}
