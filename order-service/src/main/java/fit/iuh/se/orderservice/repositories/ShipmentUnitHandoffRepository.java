package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface ShipmentUnitHandoffRepository extends JpaRepository<ShipmentUnitHandoff, UUID> {
    List<ShipmentUnitHandoff> findByOrderIdOrderByCreatedAtAsc(UUID orderId);

    boolean existsByShipmentUnitIdAndFromDriverId(UUID shipmentUnitId, UUID fromDriverId);
}
