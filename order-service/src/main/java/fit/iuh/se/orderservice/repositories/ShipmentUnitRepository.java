package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.ShipmentUnit;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

public interface ShipmentUnitRepository extends JpaRepository<ShipmentUnit, UUID> {
    List<ShipmentUnit> findByOrderId(UUID orderId);

    /** Materialize declared values before the consumer leaves JPA to call Payment. */
    @org.springframework.data.jpa.repository.Query("select unit from ShipmentUnit unit join fetch unit.orderItem where unit.order.id = :orderId")
    List<ShipmentUnit> findForAssignmentEscrow(@org.springframework.data.repository.query.Param("orderId") UUID orderId);

    List<ShipmentUnit> findByIdIn(Collection<UUID> ids);

    /** Số kiện tài xế (id fleet) còn đang nhận / chở — dùng để hoãn khoá tới khi xong chuyến (Q10). */
    long countByDriverIdAndStatusIn(UUID driverId, Collection<fit.iuh.se.orderservice.enums.ShipmentUnitStatus> statuses);
}
