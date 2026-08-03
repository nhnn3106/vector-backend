package iuh.fit.se.fleetservice.controller;

import java.util.List;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import iuh.fit.se.fleetservice.dto.vehicles.VehicleCreateRequest;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleResponse;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleUpdateRequest;
import iuh.fit.se.fleetservice.service.VehiclesService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;

@RestController
@RequestMapping("/api/v1/vehicles")
@Tag(name = "Vehicles", description = "APIs for managing fleet vehicles, including model descriptions, capacities, and driver assignments.")
public class VehiclesController {

    private final VehiclesService vehiclesService;

    public VehiclesController(VehiclesService vehiclesService) {
        this.vehiclesService = vehiclesService;
    }

    @PostMapping
    @Operation(summary = "Create vehicle profile", description = "Register a new vehicle with license plate, dimensions, and optional category.")
    public ResponseEntity<VehicleResponse> create(@Valid @RequestBody VehicleCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(vehiclesService.create(request));
    }

    @PutMapping("/{id}")
    @Operation(summary = "Update vehicle details", description = "Update attributes of a vehicle (license plate, status, description, category).")
    public ResponseEntity<VehicleResponse> update(@PathVariable UUID id, @RequestBody VehicleUpdateRequest request) {
        return ResponseEntity.ok(vehiclesService.update(id, request));
    }

    @GetMapping
    @Operation(summary = "Get all vehicles", description = "Retrieve a list of all vehicles in the fleet.")
    public ResponseEntity<List<VehicleResponse>> findAll() {
        return ResponseEntity.ok(vehiclesService.findAll());
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get vehicle by ID", description = "Retrieve details of a specific vehicle by its UUID.")
    public ResponseEntity<VehicleResponse> findById(@PathVariable UUID id) {
        return ResponseEntity.ok(vehiclesService.findById(id));
    }

    @PostMapping("/{vehicleId}/assign/{driverId}")
    @Operation(summary = "Assign vehicle to driver", description = "Link a vehicle to a driver (enforcing 1-to-1 relationship constraints).")
    public ResponseEntity<VehicleResponse> assignDriver(@PathVariable UUID vehicleId, @PathVariable UUID driverId) {
        return ResponseEntity.ok(vehiclesService.assignDriver(vehicleId, driverId));
    }

    @PostMapping("/{vehicleId}/revoke")
    @Operation(summary = "Revoke driver from vehicle", description = "Remove the association between a vehicle and its driver.")
    public ResponseEntity<VehicleResponse> revokeDriver(@PathVariable UUID vehicleId) {
        return ResponseEntity.ok(vehiclesService.revokeDriver(vehicleId));
    }

    @GetMapping("/{id}/status")
    @Operation(summary = "Get vehicle status", description = "Retrieve the current operational status (e.g., ACTIVE, MAINTENANCE, INACTIVE) of a vehicle.")
    public ResponseEntity<VehicleResponse> findStatus(@PathVariable UUID id) {
        return ResponseEntity.ok(vehiclesService.findStatus(id));
    }
}