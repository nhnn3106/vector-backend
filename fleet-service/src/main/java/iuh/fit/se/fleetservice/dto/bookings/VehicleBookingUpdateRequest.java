package iuh.fit.se.fleetservice.dto.bookings;

import lombok.Data;

import java.time.LocalDateTime;
import java.util.UUID;

@Data
public class VehicleBookingUpdateRequest {
    private UUID vehicleId;
    private UUID driverId;
    private UUID orderId;
    private UUID manifestId;
    private UUID taskId;
    private LocalDateTime plannedStartAt;
    private LocalDateTime plannedEndAt;
    private String note;
}