package iuh.fit.se.fleetservice.controller;

import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingCreateRequest;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingResponse;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingUpdateRequest;
import iuh.fit.se.fleetservice.enums.VehicleBookingStatus;
import iuh.fit.se.fleetservice.service.VehicleBookingsService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/vehicle-bookings")
@Tag(name = "Vehicle Bookings", description = "APIs for scheduling and booking fleet vehicles for specific shifts, routes, orders, or manifests.")
public class VehicleBookingsController {

    private final VehicleBookingsService vehicleBookingsService;

    public VehicleBookingsController(VehicleBookingsService vehicleBookingsService) {
        this.vehicleBookingsService = vehicleBookingsService;
    }

    @PostMapping
    @Operation(summary = "Create vehicle booking", description = "Create a booking reservation for a vehicle during a planned time window.")
    public ResponseEntity<VehicleBookingResponse> create(@Valid @RequestBody VehicleBookingCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(vehicleBookingsService.create(request));
    }

    @PutMapping("/{id}")
    @Operation(summary = "Update booking details", description = "Update the planned schedule, route assignments, or metadata of a booking.")
    public ResponseEntity<VehicleBookingResponse> update(@PathVariable UUID id, @RequestBody VehicleBookingUpdateRequest request) {
        return ResponseEntity.ok(vehicleBookingsService.update(id, request));
    }

    @PatchMapping("/{id}/status")
    @Operation(summary = "Update booking status", description = "Manually change a booking's status (e.g., PENDING, CONFIRMED, COMPLETED, CANCELLED).")
    public ResponseEntity<VehicleBookingResponse> updateStatus(@PathVariable UUID id, @Valid @RequestBody VehicleBookingStatusUpdateRequest request) {
        return ResponseEntity.ok(vehicleBookingsService.updateStatus(id, request));
    }

    @PostMapping("/{id}/start")
    @Operation(summary = "Start booking", description = "Transition booking state to ACTIVE and set the actual start time.")
    public ResponseEntity<VehicleBookingResponse> startBooking(@PathVariable UUID id) {
        return ResponseEntity.ok(vehicleBookingsService.startBooking(id));
    }

    @PostMapping("/{id}/complete")
    @Operation(summary = "Complete booking", description = "Transition booking state to COMPLETED and set the actual completion time.")
    public ResponseEntity<VehicleBookingResponse> completeBooking(@PathVariable UUID id) {
        return ResponseEntity.ok(vehicleBookingsService.completeBooking(id));
    }

    @PostMapping("/{id}/cancel")
    @Operation(summary = "Cancel booking", description = "Cancel the booking reservation.")
    public ResponseEntity<VehicleBookingResponse> cancelBooking(@PathVariable UUID id) {
        return ResponseEntity.ok(vehicleBookingsService.cancelBooking(id));
    }

    @GetMapping
    @Operation(summary = "Search bookings", description = "Search and filter vehicle bookings by status, vehicle, driver, order, manifest, or task.")
    public ResponseEntity<List<VehicleBookingResponse>> findAll(
            @RequestParam(required = false) VehicleBookingStatus status,
            @RequestParam(required = false) UUID vehicleId,
            @RequestParam(required = false) UUID driverId,
            @RequestParam(required = false) UUID orderId,
            @RequestParam(required = false) UUID manifestId,
            @RequestParam(required = false) UUID taskId) {
        return ResponseEntity.ok(vehicleBookingsService.findAll(status, vehicleId, driverId, orderId, manifestId, taskId));
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get booking by ID", description = "Retrieve details of a single vehicle booking by UUID.")
    public ResponseEntity<VehicleBookingResponse> findById(@PathVariable UUID id) {
        return ResponseEntity.ok(vehicleBookingsService.findById(id));
    }

    @GetMapping("/by-vehicle/{vehicleId}")
    @Operation(summary = "Get bookings by Vehicle ID", description = "Retrieve booking history or schedules for a specific vehicle.")
    public ResponseEntity<List<VehicleBookingResponse>> findByVehicleId(@PathVariable UUID vehicleId) {
        return ResponseEntity.ok(vehicleBookingsService.findByVehicleId(vehicleId));
    }

    @GetMapping("/by-driver/{driverId}")
    @Operation(summary = "Get bookings by Driver ID", description = "Retrieve all bookings assigned to a specific driver.")
    public ResponseEntity<List<VehicleBookingResponse>> findByDriverId(@PathVariable UUID driverId) {
        return ResponseEntity.ok(vehicleBookingsService.findByDriverId(driverId));
    }

    @GetMapping("/available-vehicles")
    @Operation(summary = "Find available vehicles", description = "Retrieve a list of available vehicle UUIDs during a planned time window (plannedStartAt to plannedEndAt).")
    public ResponseEntity<List<UUID>> findAvailableVehicles(@RequestParam LocalDateTime plannedStartAt,
                                                            @RequestParam LocalDateTime plannedEndAt) {
        return ResponseEntity.ok(vehicleBookingsService.findAvailableVehicleIds(plannedStartAt, plannedEndAt));
    }
}