package fit.iuh.se.paymentservice.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import lombok.Data;

@Data
public class PaymentReviewRequest {
    @NotBlank(message = "Review reason is required")
    @Size(max = 160, message = "Review reason must not exceed 160 characters")
    private String reason;
}
