package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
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

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}
