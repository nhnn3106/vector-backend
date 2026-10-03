package fit.iuh.se.orderservice.dto.event;

import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import lombok.*;

import java.io.Serializable;
import java.math.BigDecimal;
import java.util.UUID;

/** Immutable routing snapshot for one physical shipment unit. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ShipmentUnitDispatchDto implements Serializable {
    private UUID shipmentUnitId;
    private UUID orderItemId;
    private String unitCode;
    /** Tên kiện hàng doanh nghiệp đặt (OrderItem#itemName) — để tài xế nhận biết kiện nào giao cho ai. */
    private String itemName;
    private Double weightKg;
    private Double lengthCm;
    private Double widthCm;
    private Double heightCm;
    private Double volumeCbm;
    private Boolean fragile;
    private Boolean keepUpright;
    private TemperatureRequirement temperatureRequirement;
    /**
     * Giá trị khai báo của riêng kiện này (OrderItem#declaredValue). Đơn nhiều
     * kiện có thể chia cho nhiều xe, nên dispatcher cần số của từng kiện để
     * mỗi điểm dừng chỉ mang tiền hàng và phần phí ship của đúng các kiện tài
     * xế đó chở.
     */
    private BigDecimal declaredValue;
}
