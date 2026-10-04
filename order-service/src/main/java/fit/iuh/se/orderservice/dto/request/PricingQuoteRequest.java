package fit.iuh.se.orderservice.dto.request;

import fit.iuh.se.orderservice.enums.ServiceType;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.NotEmpty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.util.List;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PricingQuoteRequest {

    private java.util.UUID enterpriseId;
    private java.util.UUID loyaltyVoucherId;

    @NotNull(message = "Pickup location is required")
    @Valid
    private PricingLocationRequest pickup;

    @NotNull(message = "Drop-off location is required")
    @Valid
    private PricingLocationRequest dropoff;

    @NotNull(message = "Service type is required")
    private ServiceType serviceType;

    /** Each line describes identical physical packages; quantity expands it into units. */
    @NotEmpty(message = "At least one package specification is required")
    @Valid
    private List<PricingPackageRequest> packages;
}
