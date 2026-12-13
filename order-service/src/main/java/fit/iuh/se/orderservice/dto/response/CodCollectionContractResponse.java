package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.enums.OrderStatus;
import lombok.Builder;
import lombok.Value;

import java.math.BigDecimal;
import java.util.UUID;

@Value
@Builder
public class CodCollectionContractResponse {
    UUID orderId;
    String orderCode;
    UUID fleetDriverId;
    UUID driverUserId;
    UUID businessUserId;
    String paymentMethod;
    OrderStatus orderStatus;
    /** Giá khai các kiện của tài xế — số ký quỹ đang giữ (dùng khi nhả/hoàn ký quỹ). */
    BigDecimal declaredValue;
    /**
     * Tiền hàng tài xế phải thu của người nhận = Σ giá khai các kiện chưa "Đã
     * thanh toán" (≤ declaredValue), áp cho cả COD lẫn PREPAID.
     */
    BigDecimal collectibleValue;
    /**
     * GOODS: QR thu tiền hàng (= collectibleValue) trả cho doanh nghiệp.
     * SHIPPING_FEE: đơn COD không có tiền hàng phải thu (mọi kiện đã thanh toán,
     * hoặc đơn cũ khai giá 0) — QR chỉ thu phí ship (= shippingFee) thay cho tiền mặt.
     */
    String collectionKind;
    /** Phần phí ship của tài xế này (đã làm tròn tới đồng), chỉ dùng cho SHIPPING_FEE. */
    BigDecimal shippingFee;
    boolean collectionEligible;
    /**
     * true = hợp đồng dựng từ các kiện tài xế này đã bàn giao sau tai nạn / hỏng
     * xe (không còn đứng tên họ), chỉ để nhả ký quỹ — payment-service nhả cả khi
     * đơn đang hoàn hàng.
     */
    boolean handoffRelease;
    /**
     * true = hợp đồng chỉ gồm các kiện được chỉ định (huỷ một phần đơn) để nhả
     * đúng ký quỹ của chúng — payment-service không được huỷ phần thu hộ COD
     * của các kiện khác của tài xế này.
     */
    boolean partialRelease;
}
