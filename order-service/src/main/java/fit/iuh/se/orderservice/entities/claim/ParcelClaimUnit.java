package fit.iuh.se.orderservice.entities.claim;

import jakarta.persistence.*;
import lombok.*;

import java.math.BigDecimal;
import java.util.UUID;

/** Một kiện trong hồ sơ; giá khai, cờ "Đã thanh toán" và phần cước chụp lại lúc mở hồ sơ. */
@Entity
@Table(name = "parcel_claim_units")
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ParcelClaimUnit {
    @Id
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "claim_id", nullable = false)
    private ParcelClaim claim;

    @Column(name = "shipment_unit_id", nullable = false)
    private UUID shipmentUnitId;

    @Column(name = "unit_code", length = 60)
    private String unitCode;

    @Column(name = "item_name")
    private String itemName;

    @Column(name = "driver_id")
    private UUID driverId;

    @Column(name = "declared_value", precision = 15, scale = 2)
    private BigDecimal declaredValue;

    @Column(name = "goods_paid", nullable = false)
    private boolean goodsPaid;

    @Column(name = "fare_share", precision = 15, scale = 2)
    private BigDecimal fareShare;

    /** Kiện thiếu lúc giao: ký quỹ chưa nhả, còn giữ trên sổ payment. */
    @Column(name = "escrow_still_held", nullable = false)
    private boolean escrowStillHeld;
}
