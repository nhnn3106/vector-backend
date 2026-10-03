package iuh.fit.se.fleetservice.dto.categories;

import iuh.fit.se.fleetservice.enums.Refrigeration;
import iuh.fit.se.fleetservice.enums.VehicleType;
import lombok.Data;

@Data
public class VehicleCategoryUpdateRequest {
    private String name;
    private VehicleType vehicleType;
    private Double maxWeight;
    private Double boxLength;
    private Double boxWidth;
    private Double boxHeight;

    /** Chỉ admin gọi các API này; xe tự khai qua đăng ký đi đường event. */
    private Refrigeration refrigeration;
    private Boolean refrigerationVerified;
}
