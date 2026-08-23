package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CodSettlementQrDto {
    private String driverId;
    private BigDecimal amountToSettle;
    private String bankName;
    private String accountNumber;
    private String accountHolder;
    private String transferContent; // e.g. "COD 101"
    private String qrImageUrl;      // VietQR quick-link
}
