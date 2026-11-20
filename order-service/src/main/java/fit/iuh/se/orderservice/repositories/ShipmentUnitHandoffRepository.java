package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface ShipmentUnitHandoffRepository extends JpaRepository<ShipmentUnitHandoff, UUID> {
    List<ShipmentUnitHandoff> findByOrderIdOrderByCreatedAtAsc(UUID orderId);

    boolean existsByShipmentUnitIdAndFromDriverId(UUID shipmentUnitId, UUID fromDriverId);

    /** Các dòng bàn giao của tài xế này cho những kiện đã cho — thay cho {@code existsBy…} gọi từng kiện. */
    List<ShipmentUnitHandoff> findByShipmentUnitIdInAndFromDriverId(java.util.Collection<UUID> shipmentUnitIds, UUID fromDriverId);

    /** Kiện tài xế gặp sự cố đã bàn giao mà ký quỹ còn giữ. */
    List<ShipmentUnitHandoff> findByOrderIdAndEscrowReleasedAtIsNull(UUID orderId);

    List<ShipmentUnitHandoff> findByOrderIdAndFromDriverIdAndEscrowReleasedAtIsNull(UUID orderId, UUID fromDriverId);

    /** Dòng bàn giao chưa có toạ độ (báo sự cố không GPS) — chờ điều phối viên nhập. */
    List<ShipmentUnitHandoff> findByOrderIdAndFromDriverIdAndLatIsNull(UUID orderId, UUID fromDriverId);
}
