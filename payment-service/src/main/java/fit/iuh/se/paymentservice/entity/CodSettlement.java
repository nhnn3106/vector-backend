package fit.iuh.se.paymentservice.entity;

import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;

@Entity
@Table(name = "cod_settlements", uniqueConstraints =
        @UniqueConstraint(name = "uk_cod_settlement_order_driver", columnNames = {"order_id", "driver_user_id"}))
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CodSettlement {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "order_id", nullable = false, length = 100)
    private String orderId;

    @Column(name = "driver_user_id", nullable = false, length = 100)
    private String driverUserId;

    @Column(name = "fleet_driver_id", nullable = false, length = 100)
    private String fleetDriverId;

    @Column(name = "business_user_id", nullable = false, length = 100)
    private String businessUserId;

    @Column(name = "order_code", length = 100)
    private String orderCode;

    /** GOODS = tiền hàng trả doanh nghiệp; SHIPPING_FEE = phí ship đơn COD khai giá 0. */
    @Column(name = "kind", nullable = false, length = 24)
    @Builder.Default
    private String kind = CodCollectionContractDto.KIND_GOODS;

    @Column(name = "amount", nullable = false, precision = 19, scale = 2)
    private BigDecimal amount;

    @Enumerated(EnumType.STRING)
    @Column(name = "state", nullable = false, length = 24)
    @Builder.Default
    private CodSettlementState state = CodSettlementState.OPEN;

    @Column(name = "winning_reference_code", length = 100)
    private String winningReferenceCode;

    @Column(name = "settled_at")
    private LocalDateTime settledAt;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;

    @Version
    @Column(name = "version", nullable = false)
    private long version;
}
