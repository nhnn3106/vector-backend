package fit.iuh.se.orderservice.dto.request;

import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import lombok.*;

/** Physical specification for a homogeneous package line used for quoting. */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PricingPackageRequest {
    @NotNull(message = "Package weight is required")
    @DecimalMin(value = "0.001", message = "Package weight must be greater than zero")
    private Double weight;

    @NotNull(message = "Package length is required")
    @DecimalMin(value = "0.1", message = "Package length must be greater than zero")
    private Double length;

    @NotNull(message = "Package width is required")
    @DecimalMin(value = "0.1", message = "Package width must be greater than zero")
    private Double width;

    @NotNull(message = "Package height is required")
    @DecimalMin(value = "0.1", message = "Package height must be greater than zero")
    private Double height;

    @Min(value = 1, message = "Package quantity must be at least one")
    private int quantity;

    /** Cờ hàng đi vào khoá báo giá (phụ phí ở Phase 3). */
    private Boolean isFragile;

    private TemperatureRequirement temperatureRequirement;
}
