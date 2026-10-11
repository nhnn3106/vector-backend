package fit.iuh.se.paymentservice.dto;

import java.math.BigDecimal;
import java.util.UUID;

public record PrepaidHoldResponse(UUID operationId, UUID orderId, String status,
        BigDecimal amount, Long transactionId, String failureCode, String failureMessage) {
}
