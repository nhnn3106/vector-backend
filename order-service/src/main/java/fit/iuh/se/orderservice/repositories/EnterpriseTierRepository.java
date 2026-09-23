package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.EnterpriseTier;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface EnterpriseTierRepository extends JpaRepository<EnterpriseTier, UUID> {
    Optional<EnterpriseTier> findFirstByOwnerUserId(UUID ownerUserId);
}
