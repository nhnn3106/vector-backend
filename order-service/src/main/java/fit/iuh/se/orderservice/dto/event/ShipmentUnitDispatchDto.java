package fit.iuh.se.orderservice.dto.event;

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
    /**
     * Giá trị khai báo của riêng kiện này (OrderItem#declaredValue). Đơn nhiều
     * kiện có thể chia cho nhiều xe, nên dispatcher cần số của từng kiện để
     * mỗi điểm dừng chỉ mang tiền hàng và phần phí ship của đúng các kiện tài
     * xế đó chở.
     */
    private BigDecimal declaredValue;
    /** Người nhận đã trả tiền hàng của kiện này — tài xế không thu. */
    private Boolean goodsPaid;
    /** Tiền hàng tài xế thu của kiện này (= goodsPaid ? 0 : declaredValue). */
    private BigDecimal codValue;
}
