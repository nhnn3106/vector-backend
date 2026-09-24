package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.DriverTier;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.UUID;

public interface DriverTierRepository extends JpaRepository<DriverTier, UUID> {
}
