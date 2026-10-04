package fit.iuh.se.orderservice.dto.request;

import fit.iuh.se.orderservice.enums.CancellationReason;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import lombok.*;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CancelOrderRequest {
    @NotNull(message = "Cancellation reason code is required")
    private CancellationReason reasonCode;

    @Size(max = 1000, message = "Cancellation reason note must be at most 1000 characters")
    private String reasonNote;
}
