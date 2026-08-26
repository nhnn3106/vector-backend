package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;

/**
 * Thông tin chuyển khoản để nạp tiền vào ví. Cùng dạng với
 * {@link CodSettlementQrDto} nhưng nội dung chuyển khoản là "VEC NAP ...", khớp
 * với mẫu mà webhook Sepay đang nhận dạng.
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
}
