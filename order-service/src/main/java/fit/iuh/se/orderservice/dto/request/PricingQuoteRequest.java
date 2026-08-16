package fit.iuh.se.orderservice.dto.request;

import fit.iuh.se.orderservice.enums.ServiceType;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PricingQuoteRequest {

    @NotNull(message = "Pickup location is required")
    @Valid
    private PricingLocationRequest pickup;

    @NotNull(message = "Drop-off location is required")
    @Valid
    private PricingLocationRequest dropoff;

    @NotNull(message = "Service type is required")
    private ServiceType serviceType;
}
