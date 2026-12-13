package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.claim.ParcelClaimEvent;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface ParcelClaimEventRepository extends JpaRepository<ParcelClaimEvent, UUID> {
    List<ParcelClaimEvent> findByClaimIdOrderByCreatedAtAsc(UUID claimId);
}
