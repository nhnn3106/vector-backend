package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Giao không thành công và tài xế đã hoàn hàng về điểm lấy — mỗi tài xế một
 * event, payment-service nhả ký quỹ, thu doanh nghiệp phí hoàn (COD thu thêm
 * cước) và trả tài xế cước + phí hoàn.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderReturnedEvent implements Serializable {
    private UUID orderId;
    private String orderCode;
    private UUID driverId;
    private UUID businessUserId;
    private String paymentMethod;
    /** STANDARD / EXPRESS — như OrderDeliveredEvent.serviceType. */
    private String serviceType;
    private BigDecimal declaredValue;
    /**
     * Tiền hàng tài xế đã thu của người nhận trong phần kiện này (Σ giá khai các
     * quy cách chưa "Đã thanh toán"), ≤ declaredValue. Phần còn lại của ký quỹ
     * (declaredValue − codValue) hoàn về tài xế. Null = event cũ: dùng
     * COD ? declaredValue : 0.
     */
    private BigDecimal codValue;
    private BigDecimal shippingFee;
    private BigDecimal baseShippingFee;
    private BigDecimal returnFee;
    private BigDecimal platformFeeRate;
    private LocalDateTime returnedAt;
}
