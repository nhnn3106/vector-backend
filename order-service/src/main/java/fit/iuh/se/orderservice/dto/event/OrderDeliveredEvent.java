package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderDeliveredEvent implements Serializable {
    private UUID orderId;
    private String orderCode;
    private UUID driverId;
    private UUID businessUserId;
    private String paymentMethod;
    /** STANDARD / EXPRESS — payment-service ghi vào sổ doanh thu nền tảng để báo cáo theo loại dịch vụ. */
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
    /** Phần cước GỐC (trước ưu đãi hạng doanh nghiệp) của tài xế này — cơ sở trả tài xế. */
    private BigDecimal baseShippingFee;
    /** Phí nền tảng theo hạng tài xế lúc giao (vd. 0.08); payment-service dùng mặc định khi thiếu. */
    private BigDecimal platformFeeRate;
    /**
     * Đơn COD được bàn giao giữa đường: tài xế đã thu tiền mặt cước ở điểm giao
     * (người cầm kiện tới cuối). Có giá trị khi tài xế của event này chỉ chở một
     * đoạn rồi bàn giao — phần cước của họ phải lấy từ ví người đã thu tiền.
     */
    private UUID fareCollectorDriverId;
    private LocalDateTime deliveredAt;
}
