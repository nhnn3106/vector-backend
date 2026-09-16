package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.time.LocalDateTime;

/**
 * Mã VietQR để khách nhận hàng chuyển khoản thanh toán tiền hàng thay vì trả
 * tiền mặt cho tài xế. Cùng dạng với {@link WalletDepositQrDto} nhưng nội
 * dung chuyển khoản là "VEC GIAO {orderCode}".
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DeliveryCollectionQrDto {
    private String orderId;
    private String orderCode;
    private BigDecimal amount;
    private String bankName;
    private String accountNumber;
    private String accountHolder;
    private String transferContent;
    private String qrImageUrl;
    /**
     * Mốc phiên thu hộ ở Redis hết hạn (xem WalletService#DELIVERY_COLLECTION_TTL).
     * Chuyển khoản sau mốc này sẽ không còn phiên để khớp ở webhook nữa — UI
     * phải hiển thị rõ để tài xế không đưa QR cũ đã hết hạn cho khách.
     */
    private LocalDateTime expiresAt;
}
