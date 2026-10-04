package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.CancellationDecision;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface CancellationDecisionRepository extends JpaRepository<CancellationDecision, UUID> {
    List<CancellationDecision> findByRequestIdOrderByCreatedAtAsc(UUID requestId);
    List<CancellationDecision> findByOrderIdOrderByCreatedAtDesc(UUID orderId);
}
