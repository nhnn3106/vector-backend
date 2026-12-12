package fit.iuh.se.orderservice.entities;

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

    @Column(name = "declared_value", precision = 15, scale = 2)
    private BigDecimal declaredValue;

    /**
     * Người nhận đã trả tiền hàng của quy cách này cho doanh nghiệp: tài xế không
     * thu tiền hàng các kiện của nó (giá khai vẫn dùng để giữ ký quỹ / đền bù).
     * Áp cho cả đơn COD lẫn PREPAID — paymentMethod chỉ quyết định ai trả phí ship.
     */
    @Builder.Default
    @Column(name = "goods_paid", nullable = false)
    private Boolean goodsPaid = Boolean.FALSE;

    @Column(name = "notes", columnDefinition = "TEXT")
    private String notes;
}
