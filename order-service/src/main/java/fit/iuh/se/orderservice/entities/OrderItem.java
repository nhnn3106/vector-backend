package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import jakarta.persistence.*;
import lombok.*;

import java.math.BigDecimal;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(name = "order_items")
public class OrderItem {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "order_id", nullable = false)
    @ToString.Exclude
    @EqualsAndHashCode.Exclude
    private Order order;

    @Column(name = "item_name", nullable = false)
    private String itemName;

    @Column(name = "length")
    private Double length;

    @Column(name = "height")
    private Double height;

    @Column(name = "width")
    private Double width;

    @Column(name = "weight")
    private Double weight;

    @Column(name = "quantity")
    private Integer quantity;

    @Column(name = "is_fragile")
    private Boolean isFragile;

    /** Chỉ được xoay quanh trục đứng khi xếp thùng. */
    @Column(name = "keep_upright")
    private Boolean keepUpright;

    /** Cả đơn dùng chung một mức (không trộn nhiệt độ trong một đơn). */
    @Enumerated(EnumType.STRING)
    @Column(name = "temperature_requirement", length = 16)
    private TemperatureRequirement temperatureRequirement;

    @Column(name = "declared_value", precision = 15, scale = 2)
    private BigDecimal declaredValue;

    @Column(name = "notes", columnDefinition = "TEXT")
    private String notes;

    /** MapStruct ghi đè null lên @Builder.Default, nên điền mặc định ở đây. */
    @PrePersist
    void applyCargoDefaults() {
        if (keepUpright == null) keepUpright = false;
        if (temperatureRequirement == null) temperatureRequirement = TemperatureRequirement.AMBIENT;
    }
}
