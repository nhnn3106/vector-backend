package iuh.fit.se.fleetservice.mapper;

import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingCreateRequest;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingResponse;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.VehicleBookings;
import iuh.fit.se.fleetservice.entity.Vehicles;
import org.springframework.stereotype.Component;

@Component
public class VehicleBookingMapper {
    public VehicleBookings toEntity(VehicleBookingCreateRequest request, Vehicles vehicle, Drivers driver, String bookingCode) {
        return VehicleBookings.builder()
                .bookingCode(bookingCode)
                .vehicle(vehicle)
                .driver(driver)
                .orderId(request.getOrderId())
                .manifestId(request.getManifestId())
                .taskId(request.getTaskId())
                .plannedStartAt(request.getPlannedStartAt())
                .plannedEndAt(request.getPlannedEndAt())
                .note(request.getNote())
                .build();
    }

    public void updateEntity(VehicleBookings booking, VehicleBookingUpdateRequest request, Vehicles vehicle, Drivers driver) {
        if (vehicle != null) {
            booking.setVehicle(vehicle);
        }
        if (driver != null) {
            booking.setDriver(driver);
        }
        if (request.getOrderId() != null) {
            booking.setOrderId(request.getOrderId());
        }
        if (request.getManifestId() != null) {
            booking.setManifestId(request.getManifestId());
        }
        if (request.getTaskId() != null) {
            booking.setTaskId(request.getTaskId());
        }
        if (request.getPlannedStartAt() != null) {
            booking.setPlannedStartAt(request.getPlannedStartAt());
        }
        if (request.getPlannedEndAt() != null) {
            booking.setPlannedEndAt(request.getPlannedEndAt());
        }
        if (request.getNote() != null) {
            booking.setNote(request.getNote());
        }
    }

    public VehicleBookingResponse toResponse(VehicleBookings booking) {
        return VehicleBookingResponse.builder()
                .id(booking.getId())
                .bookingCode(booking.getBookingCode())
                .vehicleId(booking.getVehicle() != null ? booking.getVehicle().getId() : null)
                .driverId(booking.getDriver() != null ? booking.getDriver().getId() : null)
                .orderId(booking.getOrderId())
                .manifestId(booking.getManifestId())
                .taskId(booking.getTaskId())
                .plannedStartAt(booking.getPlannedStartAt())
                .plannedEndAt(booking.getPlannedEndAt())
                .actualStartAt(booking.getActualStartAt())
                .actualEndAt(booking.getActualEndAt())
                .note(booking.getNote())
                .status(booking.getStatus())
                .createdAt(booking.getCreatedAt())
                .updatedAt(booking.getUpdatedAt())
                .build();
    }
}