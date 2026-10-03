package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.ShipmentUnitSlaSnapshot;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface ShipmentUnitSlaSnapshotRepository extends JpaRepository<ShipmentUnitSlaSnapshot, UUID> {
    Optional<ShipmentUnitSlaSnapshot> findByShipmentUnitId(UUID shipmentUnitId);
}
