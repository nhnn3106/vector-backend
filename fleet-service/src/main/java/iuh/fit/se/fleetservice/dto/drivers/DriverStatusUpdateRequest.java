package iuh.fit.se.fleetservice.dto.drivers;

import iuh.fit.se.fleetservice.enums.DriverStatus;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class DriverStatusUpdateRequest {
    @NotNull(message = "status is required")
    private DriverStatus status;
}