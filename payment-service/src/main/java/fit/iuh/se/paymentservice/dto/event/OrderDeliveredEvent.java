package fit.iuh.se.paymentservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.time.LocalDateTime;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderDeliveredEvent {
    private String eventId;
    private String eventType;
    private String orderId;
    private String orderCode;
    private String driverId;
    private String manifestId;
    private String businessUserId;
    private String paymentMethod; // "COD", "PREPAID", "WALLET", etc.
    /** STANDARD / EXPRESS — chỉ để ghi sổ doanh thu nền tảng; null với event cũ. */
    private String serviceType;
    private BigDecimal declaredValue;
    /**
     * Tiền hàng tài xế thu của người nhận (giá khai các kiện chưa "Đã thanh
     * toán"), ≤ declaredValue. Null = order-service bản cũ: COD ? declaredValue : 0.
     */
    private BigDecimal codValue;

    /** codValue đã tính mặc định cho event cũ, chặn trong [0, declaredValue]. */
    public BigDecimal effectiveCodValue() {
        BigDecimal declared = declaredValue != null && declaredValue.signum() > 0 ? declaredValue : BigDecimal.ZERO;
        BigDecimal cod = codValue != null ? codValue
                : ("COD".equalsIgnoreCase(paymentMethod) ? declared : BigDecimal.ZERO);
        if (cod.signum() < 0) {
            return BigDecimal.ZERO;
        }
        return cod.compareTo(declared) > 0 ? declared : cod;
    }
    private BigDecimal shippingFee;
    /** Phần cước GỐC (trước ưu đãi hạng doanh nghiệp) của tài xế này; null với event cũ / đơn không có ưu đãi. */
    private BigDecimal baseShippingFee;
    /** Phí nền tảng theo hạng tài xế, chốt bên order-service lúc giao (vd. 0.08). Thiếu thì dùng mặc định. */
    private BigDecimal platformFeeRate;
    private String currency;
    /**
     * Đơn COD được bàn giao giữa đường (tai nạn): tài xế đã thu tiền mặt cước ở
     * điểm giao. Khác {@link #driverId} nghĩa là tài xế này chỉ chở một đoạn —
     * phần cước của họ được chuyển từ ví người thu tiền. Null với event thường.
     */
    private String fareCollectorDriverId;
    private LocalDateTime deliveredAt;
}
