package iuh.fit.se.fleetservice.dto.categories;

import iuh.fit.se.fleetservice.enums.Refrigeration;
import iuh.fit.se.fleetservice.enums.VehicleType;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import lombok.Data;

@Data
public class VehicleCategoryCreateRequest {
    @NotBlank(message = "Tên danh mục không được để trống!")
    private String name;

    @NotNull(message = "Vehicle Type is required!")
    private VehicleType vehicleType;

    @NotNull(message = "Max weight is required!")
    @Positive(message = "Max weight must be greater than 0")
    private Double maxWeight;

    @NotNull(message = "Box length is required!")
    @Positive(message = "Box length must be greater than 0")
    private Double boxLength;

    @NotNull(message = "Box width is required!")
    @Positive(message = "Box width must be greater than 0")
    private Double boxWidth;

    @NotNull(message = "Box height is required!")
    @Positive(message = "Box height must be greater than 0")
    private Double boxHeight;

    /** Chỉ admin gọi các API này; xe tự khai qua đăng ký đi đường event. */
    private Refrigeration refrigeration;
    private Boolean refrigerationVerified;
}
