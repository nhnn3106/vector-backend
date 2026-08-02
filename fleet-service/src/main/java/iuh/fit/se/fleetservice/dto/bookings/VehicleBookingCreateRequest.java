package iuh.fit.se.fleetservice.dto.bookings;

import jakarta.validation.constraints.NotNull;
import lombok.Data;

import java.time.LocalDateTime;
import java.util.UUID;

@Data
public class VehicleBookingCreateRequest {
    @NotNull(message = "Vehicle is required")
    private UUID vehicleId;

    @NotNull(message = "Driver is required")
    private UUID driverId;

    private UUID orderId;
    private UUID manifestId;
    private UUID taskId;

    @NotNull(message = "Planned start time is required")
    private LocalDateTime plannedStartAt;

    @NotNull(message = "Planned end time is required")
    private LocalDateTime plannedEndAt;

    private String note;
}