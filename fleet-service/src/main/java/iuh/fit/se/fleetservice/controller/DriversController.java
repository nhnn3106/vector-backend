package iuh.fit.se.fleetservice.controller;

import java.util.List;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import iuh.fit.se.fleetservice.dto.drivers.DriverCreateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverResponse;
import iuh.fit.se.fleetservice.dto.drivers.DriverStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverUpdateRequest;
import iuh.fit.se.fleetservice.service.DriversService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;

@RestController
@RequestMapping("/api/v1/drivers")
@Tag(name = "Drivers", description = "APIs for driver profiles, status updates, and vehicle assignment synchronization.")
public class DriversController {

    private final DriversService driversService;

    public DriversController(DriversService driversService) {
        this.driversService = driversService;
    }

    @PostMapping
    @Operation(summary = "Create driver profile", description = "Register an operational driver profile linked to its parent User identity in IAM Service.")
    public ResponseEntity<DriverResponse> create(@Valid @RequestBody DriverCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(driversService.create(request));
    }

    @PutMapping("/{id}")
    @Operation(summary = "Update driver profile", description = "Update personal information, license numbers, and other details of a driver.")
    public ResponseEntity<DriverResponse> update(@PathVariable UUID id, @RequestBody DriverUpdateRequest request) {
        return ResponseEntity.ok(driversService.update(id, request));
    }

    @GetMapping
    @Operation(summary = "Get all drivers", description = "Retrieve a list of all drivers in the system.")
    public ResponseEntity<List<DriverResponse>> findAll() {
        return ResponseEntity.ok(driversService.findAll());
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get driver by ID", description = "Retrieve detailed driver profile by its UUID.")
    public ResponseEntity<DriverResponse> findById(@PathVariable UUID id) {
        return ResponseEntity.ok(driversService.findById(id));
    }

    @GetMapping("/notification-recipients")
    @Operation(summary = "Approved, unlocked drivers (internal)",
            description = "Danh sách (driverId, userId) tài xế đã duyệt hồ sơ và không bị khoá — order-service dùng để gửi thông báo chung như đổi bảng giá. Chỉ khoá nội bộ.")
    public ResponseEntity<List<java.util.Map<String, UUID>>> notificationRecipients(
            org.springframework.security.core.Authentication authentication) {
        boolean internal = authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> "ROLE_INTERNAL".equals(authority.getAuthority()));
        if (!internal) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }
        return ResponseEntity.ok(driversService.notificationRecipients());
    }

    @GetMapping("/user/{userId}")
    @Operation(summary = "Get driver by IAM user ID", description = "Resolves the Fleet profile linked to a verified IAM user.")
    public ResponseEntity<DriverResponse> findByUserId(@PathVariable UUID userId) {
        return ResponseEntity.ok(driversService.findByUserId(userId));
    }

    @PatchMapping("/{id}/status")
    @Operation(summary = "Update driver status", description = "Change a driver's operational status (e.g., ACTIVE, INACTIVE, BUSY).")
    public ResponseEntity<DriverResponse> updateStatus(@PathVariable UUID id, @Valid @RequestBody DriverStatusUpdateRequest request) {
        return ResponseEntity.ok(driversService.updateStatus(id, request));
    }
}
