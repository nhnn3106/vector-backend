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
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import iuh.fit.se.fleetservice.dto.incidents.IncidentCreateRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentResponse;
import iuh.fit.se.fleetservice.dto.incidents.IncidentUpdateDetailsRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentsStatusUpdateRequest;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.service.IncidentsService;
import jakarta.validation.Valid;

@RestController
@RequestMapping("/api/v1/incidents")
public class IncidentsController {

    private final IncidentsService incidentsService;

    public IncidentsController(IncidentsService incidentsService) {
        this.incidentsService = incidentsService;
    }

    @PostMapping
    public ResponseEntity<IncidentResponse> create(@Valid @RequestBody IncidentCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(incidentsService.create(request));
    }

    @PutMapping("/{id}/details")
    public ResponseEntity<IncidentResponse> updateDetails(@PathVariable UUID id, @RequestBody IncidentUpdateDetailsRequest request) {
        return ResponseEntity.ok(incidentsService.updateDetails(id, request));
    }

    @PatchMapping("/{id}/status")
    public ResponseEntity<IncidentResponse> updateStatus(@PathVariable UUID id, @Valid @RequestBody IncidentsStatusUpdateRequest request) {
        return ResponseEntity.ok(incidentsService.updateStatus(id, request));
    }

    @GetMapping
    public ResponseEntity<List<IncidentResponse>> findAll(
            @RequestParam(required = false) IncidentStatus status,
            @RequestParam(required = false) IncidentType incidentType,
            @RequestParam(required = false) UUID driverId,
            @RequestParam(required = false) UUID taskId,
            @RequestParam(required = false) UUID vehicleId) {
        return ResponseEntity.ok(incidentsService.findAll(status, incidentType, driverId, taskId, vehicleId));
    }

    @GetMapping("/{id}")
    public ResponseEntity<IncidentResponse> findById(@PathVariable UUID id) {
        return ResponseEntity.ok(incidentsService.findById(id));
    }

    @GetMapping("/by-driver/{driverId}")
    public ResponseEntity<List<IncidentResponse>> findByDriverId(@PathVariable UUID driverId) {
        return ResponseEntity.ok(incidentsService.findByDriverId(driverId));
    }

    @GetMapping("/by-task/{taskId}")
    public ResponseEntity<List<IncidentResponse>> findByTaskId(@PathVariable UUID taskId) {
        return ResponseEntity.ok(incidentsService.findByTaskId(taskId));
    }

    @GetMapping("/by-vehicle/{vehicleId}")
    public ResponseEntity<List<IncidentResponse>> findByVehicleId(@PathVariable UUID vehicleId) {
        return ResponseEntity.ok(incidentsService.findByVehicleId(vehicleId));
    }
}