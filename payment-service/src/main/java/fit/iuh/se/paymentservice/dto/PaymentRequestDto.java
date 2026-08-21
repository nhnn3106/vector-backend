package fit.iuh.se.paymentservice.dto;

import lombok.Data;

import java.math.BigDecimal;

@Data
public class PaymentRequestDto {
    private String orderId;
    private Long userId; // The person paying (customer)
    private BigDecimal amount;
    private String description;
}
