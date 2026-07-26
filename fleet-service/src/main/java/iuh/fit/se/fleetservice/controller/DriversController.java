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
import jakarta.validation.Valid;

@RestController
@RequestMapping("/api/v1/drivers")
public class DriversController {

    private final DriversService driversService;

    public DriversController(DriversService driversService) {
        this.driversService = driversService;
    }

    @PostMapping
    public ResponseEntity<DriverResponse> create(@Valid @RequestBody DriverCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(driversService.create(request));
    }

    @PutMapping("/{id}")
    public ResponseEntity<DriverResponse> update(@PathVariable UUID id, @RequestBody DriverUpdateRequest request) {
        return ResponseEntity.ok(driversService.update(id, request));
    }

    @GetMapping
    public ResponseEntity<List<DriverResponse>> findAll() {
        return ResponseEntity.ok(driversService.findAll());
    }

    @GetMapping("/{id}")
    public ResponseEntity<DriverResponse> findById(@PathVariable UUID id) {
        return ResponseEntity.ok(driversService.findById(id));
    }

    @PatchMapping("/{id}/status")
    public ResponseEntity<DriverResponse> updateStatus(@PathVariable UUID id, @Valid @RequestBody DriverStatusUpdateRequest request) {
        return ResponseEntity.ok(driversService.updateStatus(id, request));
    }
}