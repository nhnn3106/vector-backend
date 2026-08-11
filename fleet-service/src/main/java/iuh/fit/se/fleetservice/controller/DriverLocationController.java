package iuh.fit.se.fleetservice.controller;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import iuh.fit.se.fleetservice.dto.location.DriverLocationResponse;
import iuh.fit.se.fleetservice.dto.location.DriverLocationUpdateRequest;
import jakarta.validation.Valid;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDateTime;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

@Slf4j
@RestController
@RequestMapping("/api/v1/drivers")
@Tag(name = "Driver Location", description = "Real-time telemetry and coordinate updates for active drivers during delivery tasks.")
public class DriverLocationController {

    // In-memory cache store for latest active driver coordinates (can be synced to Redis / location-service)
    private final Map<UUID, DriverLocationResponse> driverLocations = new ConcurrentHashMap<>();

    @PostMapping("/location")
    @Operation(summary = "Update driver location", description = "Receive real-time GPS coordinates, heading, and speed from a driver's mobile device.")
    public ResponseEntity<DriverLocationResponse> updateLocation(@Valid @RequestBody DriverLocationUpdateRequest request) {
        log.info("Updating location for driverId: {}, lat: {}, lng: {}", request.getDriverId(), request.getLatitude(), request.getLongitude());

        DriverLocationResponse response = DriverLocationResponse.builder()
                .driverId(request.getDriverId())
                .taskId(request.getTaskId())
                .latitude(request.getLatitude())
                .longitude(request.getLongitude())
                .heading(request.getHeading())
                .speed(request.getSpeed())
                .updatedAt(request.getTimestamp() != null ? request.getTimestamp() : LocalDateTime.now())
                .build();

        driverLocations.put(request.getDriverId(), response);

        return ResponseEntity.ok(response);
    }

    @GetMapping("/{driverId}/location")
    @Operation(summary = "Get current driver location", description = "Retrieve the latest cached GPS location for a specific driver.")
    public ResponseEntity<DriverLocationResponse> getLocation(@PathVariable UUID driverId) {
        DriverLocationResponse location = driverLocations.get(driverId);
        if (location == null) {
            return ResponseEntity.notFound().build();
        }
        return ResponseEntity.ok(location);
    }
}
