package fit.iuh.se.paymentservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.time.LocalDateTime;

/**
 * Giao thất bại (không có người nhận) và tài xế đã hoàn hàng về điểm lấy.
 * Mỗi tài xế một event, giống {@link OrderDeliveredEvent}: tài xế được trả cước
 * phần kiện mình chở cộng phí hoàn, doanh nghiệp chịu phí hoàn (đơn COD chịu
 * thêm cước vì người nhận chưa trả), ký quỹ tiền hàng được nhả về tài xế.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderReturnedEvent {
    private String orderId;
    private String orderCode;
    /** Id hồ sơ Fleet của tài xế, như OrderDeliveredEvent.driverId. */
    private String driverId;
    private String businessUserId;
    private String paymentMethod;
    /** STANDARD / EXPRESS — chỉ để ghi sổ doanh thu nền tảng; null với event cũ. */
    private String serviceType;
    /** Tiền hàng của các kiện tài xế này đã hoàn — đúng số ký quỹ cần nhả. */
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
    /** Phần cước doanh nghiệp thực trả cho các kiện này (sau ưu đãi hạng). */
    private BigDecimal shippingFee;
    /** Phần cước gốc trước ưu đãi — tài xế được trả trên số này. */
    private BigDecimal baseShippingFee;
    /** RETURN_FEE_RATE × shippingFee — thu thêm của doanh nghiệp, trả cho tài xế. */
    private BigDecimal returnFee;
    private BigDecimal platformFeeRate;
    private String failureReason;
    private LocalDateTime returnedAt;
}
