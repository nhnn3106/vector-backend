package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.ShipmentUnit;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

public interface ShipmentUnitRepository extends JpaRepository<ShipmentUnit, UUID> {
    List<ShipmentUnit> findByOrderId(UUID orderId);

    List<ShipmentUnit> findByIdIn(Collection<UUID> ids);
}
