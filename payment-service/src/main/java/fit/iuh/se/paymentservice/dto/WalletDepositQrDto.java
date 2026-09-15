package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.time.LocalDateTime;

/**
 * Thông tin chuyển khoản để nạp tiền vào ví — nội dung chuyển khoản là
 * "VEC NAP ...", khớp với mẫu mà webhook Sepay đang nhận dạng.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class WalletDepositQrDto {
    private String userId;
    private BigDecimal suggestedAmount;
    private String bankName;
    private String accountNumber;
    private String accountHolder;
    private String transferContent;
    private String qrImageUrl;
    /**
     * Mốc mã ngắn trong transferContent hết hạn (xem
     * WalletService#DEPOSIT_CODE_TTL). Chuyển khoản sau mốc này sẽ không khớp
     * được mã ở webhook nữa — UI phải hiển thị rõ để người dùng không dùng QR
     * cũ đã hết hạn (một trong các nguyên nhân gây "chuyển tiền không khớp
     * mã", xem CT-15 / payment_service_sepay_unmatched_transaction).
     */
    private LocalDateTime expiresAt;
}
