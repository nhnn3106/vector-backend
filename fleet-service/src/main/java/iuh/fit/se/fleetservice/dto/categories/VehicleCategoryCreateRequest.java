package iuh.fit.se.fleetservice.dto.categories;

import iuh.fit.se.fleetservice.enums.VehicleType;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import lombok.Data;

@Data
public class VehicleCategoryCreateRequest {
    @NotBlank(message = "Tên dang mục không được để trống!")
    private String name;

    @NotBlank(message = "Vehicle Type is required!")
    private VehicleType vehicleType;

    @NotBlank(message = "Max weight is required!")
    @Min(value = 1, message = "Max weight must be greater than 0")
    private Double maxWeight;

    @NotBlank(message = "Box length is required!")
    @Min(value = 1, message = "Box length must be greater than 0")
    private Double boxLength;

    @NotBlank(message = "Box width is required!")
    @Min(value = 1, message = "Box width must be greater than 0")
    private Double boxWidth;

    @NotBlank(message = "Box height is required!")
    @Min(value = 1, message = "Box height must be greater than 0")
    private Double boxHeight;
}
