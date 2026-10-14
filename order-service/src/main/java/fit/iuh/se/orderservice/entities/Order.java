package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(name = "orders")
public class Order {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "order_code", unique = true, nullable = false)
    private String orderCode;

    @Column(name = "customer_id")
    private UUID customerId;

    @Column(name = "enterprise_id")
    private UUID enterpriseId;

    @Column(name = "driver_id")
    private UUID driverId;

    @Column(name = "total_amount")
    private BigDecimal totalAmount;

    /** Cước sau khi đã trừ ưu đãi hạng doanh nghiệp — số tiền thực thu và chia cho tài xế. */
    @Column(name = "shipping_fee")
    private BigDecimal shippingFee;

    /** Cước gốc từ bảng giá, trước ưu đãi hạng. Null với đơn tạo trước khi có hạng. */
    @Column(name = "base_shipping_fee")
    private BigDecimal baseShippingFee;

    @Column(name = "tier_discount_rate", precision = 5, scale = 4)
    private BigDecimal tierDiscountRate;

    /**
     * Lịch chính sách phí (fee_policy_schedules) hiệu lực lúc tạo đơn; null = mặc
     * định. Phí nền tảng và phí hoàn của đơn tính theo chính sách này, kể cả khi
     * giao / hoàn sau ngày đổi — đúng như đã báo trước 30 ngày.
     */
    @Column(name = "fee_policy_id")
    private java.util.UUID feePolicyId;

    @Column(name = "tier_discount_amount")
    private BigDecimal tierDiscountAmount;

    /** Báo giá đã dùng để tính cước (xem {@link PricingQuote}) — tra lại phụ phí cao điểm / cung – cầu khi đối soát. */
    @Column(name = "pricing_quote_id")
    private java.util.UUID pricingQuoteId;

    @Column(name = "loyalty_voucher_id", updatable = false)
    private UUID loyaltyVoucherId;

    @Column(name = "loyalty_voucher_code", length = 64, updatable = false)
    private String loyaltyVoucherCode;

    @Builder.Default
    @Column(name = "loyalty_voucher_amount", nullable = false, precision = 19, scale = 2, updatable = false)
    private BigDecimal loyaltyVoucherAmount = BigDecimal.ZERO;

    /** Lúc mọi kiện đã giao xong — mốc tính hạn 7 ngày được sửa đánh giá và số đơn xét hạng. */
    @Column(name = "delivered_at")
    private LocalDateTime deliveredAt;

    /** Như ShipmentUnit#returnCause, cho đơn legacy không có kiện. */
    @Column(name = "return_cause", length = 30)
    private String returnCause;

    @Column(name = "final_amount")
    private BigDecimal finalAmount;

    @Column(name = "payment_method")
    private String paymentMethod;

    @Column(name = "payment_status")
    private String paymentStatus;

    @Enumerated(EnumType.STRING)
    @Column(name = "status")
    private OrderStatus status;

    @Enumerated(EnumType.STRING)
    @Column(name = "service_type")
    private ServiceType serviceType;

    @Enumerated(EnumType.STRING)
    @Column(name = "priority_type")
    private PriorityType priorityType;

    @Column(name = "notes", columnDefinition = "TEXT")
    private String notes;

    /**
     * Khoá ngẫu nhiên của link theo dõi công khai cho người nhận (V6). Cố ý
     * KHÔNG có trong OrderResponse — chỉ chủ đơn lấy được qua
     * GET /api/v1/orders/{id}/tracking-link.
     */
    @Column(name = "tracking_token", length = 64, updatable = false)
    private String trackingToken;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private LocalDateTime updatedAt;

    @OneToMany(mappedBy = "order", cascade = CascadeType.ALL, fetch = FetchType.LAZY, orphanRemoval = true)
    @Builder.Default
    private List<OrderItem> items = new ArrayList<>();

    @OneToMany(mappedBy = "order", cascade = CascadeType.ALL, fetch = FetchType.LAZY, orphanRemoval = true)
    @Builder.Default
    private List<ShipmentUnit> shipmentUnits = new ArrayList<>();

    @OneToOne(mappedBy = "order", cascade = CascadeType.ALL, orphanRemoval = true)
    private OrderContact contact;

    public void addItem(OrderItem item) {
        if (items == null) {
            items = new ArrayList<>();
        }
        items.add(item);
        item.setOrder(this);
    }

    public void addShipmentUnit(ShipmentUnit shipmentUnit) {
        if (shipmentUnits == null) {
            shipmentUnits = new ArrayList<>();
        }
        shipmentUnits.add(shipmentUnit);
        shipmentUnit.setOrder(this);
    }

    /** Mọi đường tạo đơn đều đi qua persist, nên gán ở đây thay vì sửa từng luồng tạo đơn. */
    @PrePersist
    void assignTrackingToken() {
        if (trackingToken == null) {
            trackingToken = TrackingTokens.newToken();
        }
    }

    public void setContact(OrderContact contact) {
        this.contact = contact;
        if (contact != null) {
            contact.setOrder(this);
        }
    }
}
