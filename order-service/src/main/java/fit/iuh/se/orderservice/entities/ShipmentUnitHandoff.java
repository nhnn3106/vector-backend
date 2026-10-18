package fit.iuh.se.orderservice.entities;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Một lần kiện đổi tay giữa hai tài xế giữa đường (tài xế {@code fromDriverId}
 * gặp tai nạn tại {@code lat/lng}). Ghi lúc tai nạn được xác nhận, trước khi
 * tài xế mới nhận chuyến làm {@link ShipmentUnit#getDriverId()} bị ghi đè, để
 * lúc tất toán còn biết ai đã chở đoạn nào.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(
        name = "shipment_unit_handoffs",
        uniqueConstraints = @UniqueConstraint(name = "uk_shipment_unit_handoffs_unit_driver",
                columnNames = {"shipment_unit_id", "from_driver_id"})
)
public class ShipmentUnitHandoff {
    /** Chiều kiện đang đi lúc bàn giao. */
    public enum Direction { OUTBOUND, RETURN }

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "shipment_unit_id", nullable = false)
    private UUID shipmentUnitId;

    @Column(name = "order_id", nullable = false)
    private UUID orderId;

    @Column(name = "from_driver_id", nullable = false)
    private UUID fromDriverId;

    @Enumerated(EnumType.STRING)
    @Column(name = "direction", nullable = false, length = 20)
    private Direction direction;

    /** Null khi không có GPS (phát hiện tài xế im lặng) — không chia được chiều đó. */
    @Column(name = "lat")
    private Double lat;

    @Column(name = "lng")
    private Double lng;

    @Column(name = "incident_id")
    private UUID incidentId;

    /**
     * Lúc nhả ký quỹ của {@code fromDriverId} cho kiện này: khi tài xế thay lấy
     * được kiện ở điểm bàn giao, hoặc khi đơn kết thúc. Null = vẫn đang giữ,
     * vì hàng còn trong tay tài xế gặp sự cố.
     */
    @Column(name = "escrow_released_at")
    private LocalDateTime escrowReleasedAt;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;
}
