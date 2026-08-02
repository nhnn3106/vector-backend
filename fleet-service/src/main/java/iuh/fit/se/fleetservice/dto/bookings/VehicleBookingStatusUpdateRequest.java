package iuh.fit.se.fleetservice.dto.bookings;

import iuh.fit.se.fleetservice.enums.VehicleBookingStatus;
import jakarta.validation.constraints.NotNull;
import lombok.Data;

@Data
public class VehicleBookingStatusUpdateRequest {
    @NotNull(message = "Status is required")
    private VehicleBookingStatus status;
}