package iuh.fit.se.fleetservice.controller;

import iuh.fit.se.fleetservice.dto.vehicles.VehicleCreateRequest;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleResponse;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleUpdateRequest;
import iuh.fit.se.fleetservice.service.VehiclesService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/vehicles")
public class VehiclesController {

    private final VehiclesService vehiclesService;

    public VehiclesController(VehiclesService vehiclesService) {
        this.vehiclesService = vehiclesService;
    }

    @PostMapping
    public ResponseEntity<VehicleResponse> create(@Valid @RequestBody VehicleCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(vehiclesService.create(request));
    }

    @PutMapping("/{id}")
    public ResponseEntity<VehicleResponse> update(@PathVariable UUID id, @RequestBody VehicleUpdateRequest request) {
        return ResponseEntity.ok(vehiclesService.update(id, request));
    }

    @GetMapping
    public ResponseEntity<List<VehicleResponse>> findAll() {
        return ResponseEntity.ok(vehiclesService.findAll());
    }

    @GetMapping("/{id}")
    public ResponseEntity<VehicleResponse> findById(@PathVariable UUID id) {
        return ResponseEntity.ok(vehiclesService.findById(id));
    }

    @PostMapping("/{vehicleId}/assign/{driverId}")
    public ResponseEntity<VehicleResponse> assignDriver(@PathVariable UUID vehicleId, @PathVariable UUID driverId) {
        return ResponseEntity.ok(vehiclesService.assignDriver(vehicleId, driverId));
    }

    @PostMapping("/{vehicleId}/revoke")
    public ResponseEntity<VehicleResponse> revokeDriver(@PathVariable UUID vehicleId) {
        return ResponseEntity.ok(vehiclesService.revokeDriver(vehicleId));
    }

    @GetMapping("/{id}/status")
    public ResponseEntity<VehicleResponse> findStatus(@PathVariable UUID id) {
        return ResponseEntity.ok(vehiclesService.findStatus(id));
    }
}