package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;

/**
 * Bản ghi tạm lưu trong Redis (key {@code delivery-collection:{orderCode}}) khi
 * sinh mã QR thu tiền hàng, để webhook Sepay tra ngược ra ai cần được cộng/hoàn
 * tiền khi khách chuyển khoản.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DeliveryCollectionSessionDto {
    private String orderId;
    private String orderCode;
    private String fleetDriverId;
    private String driverUserId;
    private String businessUserId;
    private BigDecimal declaredValue;
    /** Tiền hàng phải thu (≤ declaredValue). Null với phiên tạo trước = declaredValue. */
    private BigDecimal collectibleValue;
    /** null với phiên tạo trước khi có phí ship qua QR = GOODS. */
    private String collectionKind;
    private BigDecimal shippingFee;
}
