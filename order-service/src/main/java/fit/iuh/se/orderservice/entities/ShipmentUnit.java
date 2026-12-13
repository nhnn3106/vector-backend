package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.enums.PickupProgress;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;
import java.util.UUID;

/**
 * One physical parcel that can be assigned to a manifest independently of
 * the other parcels in the same order.  It deliberately has no duplicated
 * dimensions, weight or declared value; those are owned by OrderItem.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(
        name = "shipment_units",
        uniqueConstraints = {
                @UniqueConstraint(name = "uk_shipment_units_unit_code", columnNames = "unit_code"),
                @UniqueConstraint(name = "uk_shipment_units_item_number", columnNames = {"order_item_id", "unit_number"})
        }
)
public class ShipmentUnit {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "order_id", nullable = false)
    @ToString.Exclude
    @EqualsAndHashCode.Exclude
    private Order order;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "order_item_id", nullable = false)
    @ToString.Exclude
    @EqualsAndHashCode.Exclude
    private OrderItem orderItem;

    @Column(name = "unit_code", nullable = false, updatable = false)
    private String unitCode;

    /** Sequence inside the source OrderItem, starting at one. */
    @Column(name = "unit_number", nullable = false)
    private Integer unitNumber;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false)
    @Builder.Default
    private ShipmentUnitStatus status = ShipmentUnitStatus.CREATED;

    /**
     * Monotonic pickup-stop projection. Business flow updates are introduced
     * in C1 Step 3; UNKNOWN prevents false ARRIVED precision for legacy rows.
     */
    @Enumerated(EnumType.STRING)
    @Column(name = "pickup_progress", nullable = false)
    @Builder.Default
    private PickupProgress pickupProgress = PickupProgress.NOT_STARTED;

    /**
     * Tài xế đang/đã xử lý kiện này — ghi lại mỗi lần có task chạm tới kiện
     * (xem FleetEventListener), vì một đơn có thể bị chia cho nhiều tài xế
     * khác nhau (mỗi xe chỉ chở một số kiện). Khác với Order#driverId (chỉ
     * còn giữ được tài xế NHẬN SAU CÙNG khi đơn bị chia), trường này đúng cho
     * từng kiện nên dùng để tất toán (chia ký quỹ/phí ship) theo đúng tài xế
     * đã thực sự cầm kiện đó.
     */
    @Column(name = "driver_id")
    private UUID driverId;

    /**
     * Vì sao kiện đang/đã hoàn về điểm lấy: {@link ReturnCause#CANCELLATION}
     * (doanh nghiệp huỷ sau khi lấy — hoàn xong thành CANCELED, hoàn tiền như
     * cũ) hay {@link ReturnCause#DELIVERY_FAILED} (không có người nhận — hoàn
     * xong thành RETURNED, doanh nghiệp trả đủ cước + phí hoàn). Null khi kiện
     * chưa từng hoàn hoặc dữ liệu cũ (coi như CANCELLATION).
     */
    @Column(name = "return_cause", length = 30)
    private String returnCause;

    /** NOT_HANDED_OVER (shop không giao lúc lấy) / MISSING_ON_ARRIVAL (thiếu lúc giao) / CLAIM_APPROVED. */
    @Column(name = "missing_reason", length = 30)
    private String missingReason;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}
