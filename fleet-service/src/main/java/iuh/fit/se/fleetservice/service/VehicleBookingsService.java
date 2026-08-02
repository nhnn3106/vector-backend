package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingCreateRequest;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingResponse;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingUpdateRequest;
import iuh.fit.se.fleetservice.enums.VehicleBookingStatus;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

public interface VehicleBookingsService {
    VehicleBookingResponse create(VehicleBookingCreateRequest request);

    VehicleBookingResponse update(UUID id, VehicleBookingUpdateRequest request);

    VehicleBookingResponse updateStatus(UUID id, VehicleBookingStatusUpdateRequest request);

    VehicleBookingResponse startBooking(UUID id);

    VehicleBookingResponse completeBooking(UUID id);

    VehicleBookingResponse cancelBooking(UUID id);

    VehicleBookingResponse findById(UUID id);

    List<VehicleBookingResponse> findAll(VehicleBookingStatus status, UUID vehicleId, UUID driverId, UUID orderId, UUID manifestId, UUID taskId);

    List<VehicleBookingResponse> findByVehicleId(UUID vehicleId);

    List<VehicleBookingResponse> findByDriverId(UUID driverId);

    List<UUID> findAvailableVehicleIds(LocalDateTime plannedStartAt, LocalDateTime plannedEndAt);
}