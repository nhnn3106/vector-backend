package iuh.fit.se.fleetservice.dto.bookings;

import iuh.fit.se.fleetservice.enums.VehicleBookingStatus;
import lombok.Builder;
import lombok.Value;

import java.time.LocalDateTime;
import java.util.UUID;

@Value
@Builder
public class VehicleBookingResponse {
    UUID id;
    String bookingCode;
    UUID vehicleId;
    UUID driverId;
    UUID orderId;
    UUID manifestId;
    UUID taskId;
    LocalDateTime plannedStartAt;
    LocalDateTime plannedEndAt;
    LocalDateTime actualStartAt;
    LocalDateTime actualEndAt;
    String note;
    VehicleBookingStatus status;
    LocalDateTime createdAt;
    LocalDateTime updatedAt;
}