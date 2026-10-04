package fit.iuh.se.paymentservice.dto;

import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.util.UUID;

public record PrepaidHoldRequest(
        @NotNull UUID operationId,
        @NotNull UUID orderId,
        @NotBlank @Size(max = 64) String orderCode,
        @NotNull UUID ownerUserId,
        @NotNull @DecimalMin(value = "0", inclusive = false) @Digits(integer = 17, fraction = 2) BigDecimal amount) {
}
