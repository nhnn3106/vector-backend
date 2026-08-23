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
public class CodCollectionRequestDto {
    private String driverId;
    private String orderId;
    private String orderCode;
    private BigDecimal amount;
    private String customerName;
    private String notes;
}
