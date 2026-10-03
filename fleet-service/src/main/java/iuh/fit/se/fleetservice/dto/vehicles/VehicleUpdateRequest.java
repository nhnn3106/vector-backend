package iuh.fit.se.fleetservice.dto.vehicles;

import iuh.fit.se.fleetservice.enums.Refrigeration;
import iuh.fit.se.fleetservice.enums.VehicleType;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class VehicleUpdateRequest {
    private String plateNumber;
    private VehicleType vehicleType;
    private Double maxWeight;
    private Double boxLength;
    private Double boxWidth;
    private Double boxHeight;

    /** Chỉ admin gọi các API này; xe tự khai qua đăng ký đi đường event. */
    private Refrigeration refrigeration;
    private Boolean refrigerationVerified;
}
