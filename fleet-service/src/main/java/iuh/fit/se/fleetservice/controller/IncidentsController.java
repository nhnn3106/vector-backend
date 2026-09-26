package iuh.fit.se.fleetservice.controller;

import java.util.List;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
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
import iuh.fit.se.fleetservice.security.IncidentAccessPolicy;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;

@RestController
@RequestMapping("/api/v1/incidents")
@Tag(name = "Incidents", description = "APIs for reporting and tracking delivery incidents, route blocks, vehicle breakdowns, or accidents.")
public class IncidentsController {

    private final IncidentsService incidentsService;
    private final IncidentAccessPolicy incidentAccessPolicy;

    public IncidentsController(IncidentsService incidentsService, IncidentAccessPolicy incidentAccessPolicy) {
        this.incidentsService = incidentsService;
        this.incidentAccessPolicy = incidentAccessPolicy;
    }

    @PostMapping
    @Operation(summary = "Report incident", description = "Submit a new incident report linked to a driver and task.")
    public ResponseEntity<IncidentResponse> create(@Valid @RequestBody IncidentCreateRequest request, Authentication authentication) {
        incidentAccessPolicy.requireOwnedDriverOrOperator(authentication, request.getDriverId());
        return ResponseEntity.status(HttpStatus.CREATED).body(incidentsService.create(request));
    }

    @PutMapping("/{id}/details")
    @Operation(summary = "Update incident details", description = "Modify the details or description of a reported incident.")
    public ResponseEntity<IncidentResponse> updateDetails(@PathVariable UUID id, @RequestBody IncidentUpdateDetailsRequest request, Authentication authentication) {
        incidentAccessPolicy.requireOperator(authentication);
        return ResponseEntity.ok(incidentsService.updateDetails(id, request));
    }

    @PatchMapping("/{id}/status")
    @Operation(summary = "Update incident status", description = "Update the processing status of an incident (e.g., REPORTED, PROCESSING, RESOLVED).")
    public ResponseEntity<IncidentResponse> updateStatus(@PathVariable UUID id, @Valid @RequestBody IncidentsStatusUpdateRequest request, Authentication authentication) {
        incidentAccessPolicy.requireOperator(authentication);
        return ResponseEntity.ok(incidentsService.updateStatus(id, request));
    }

    @PostMapping("/{id}/confirm-safe")
    @Operation(summary = "Driver confirms they are safe", description = "Cancels a suspected-accident confirmation window (auto-opened after 5 minutes of silence while BUSY) before it times out.")
    public ResponseEntity<IncidentResponse> confirmSafe(@PathVariable UUID id, @RequestParam UUID driverId, Authentication authentication) {
        incidentAccessPolicy.requireOwnedDriver(authentication, driverId);
        return ResponseEntity.ok(incidentsService.confirmDriverSafe(id, driverId));
    }

    @GetMapping
    @Operation(summary = "Search incidents", description = "Query incident reports using filters like status, type, driverId, taskId, or vehicleId.")
    public ResponseEntity<List<IncidentResponse>> findAll(
            @RequestParam(required = false) IncidentStatus status,
            @RequestParam(required = false) IncidentType incidentType,
            @RequestParam(required = false) UUID driverId,
            @RequestParam(required = false) UUID taskId,
            @RequestParam(required = false) UUID vehicleId,
            Authentication authentication) {
        incidentAccessPolicy.requireOperator(authentication);
        return ResponseEntity.ok(incidentsService.findAll(status, incidentType, driverId, taskId, vehicleId));
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get incident by ID", description = "Retrieve a single incident report details by its UUID.")
    public ResponseEntity<IncidentResponse> findById(@PathVariable UUID id, Authentication authentication) {
        incidentAccessPolicy.requireOperator(authentication);
        return ResponseEntity.ok(incidentsService.findById(id));
    }

    @GetMapping("/by-driver/{driverId}")
    @Operation(summary = "Get incidents by Driver ID", description = "Retrieve all incidents reported by or related to a specific driver.")
    public ResponseEntity<List<IncidentResponse>> findByDriverId(@PathVariable UUID driverId, Authentication authentication) {
        incidentAccessPolicy.requireOwnedDriverOrOperator(authentication, driverId);
        return ResponseEntity.ok(incidentsService.findByDriverId(driverId));
    }

    @GetMapping("/by-task/{taskId}")
    @Operation(summary = "Get incidents by Task ID", description = "Retrieve all incidents recorded during a specific task's execution.")
    public ResponseEntity<List<IncidentResponse>> findByTaskId(@PathVariable UUID taskId, Authentication authentication) {
        incidentAccessPolicy.requireOperator(authentication);
        return ResponseEntity.ok(incidentsService.findByTaskId(taskId));
    }

    @GetMapping("/by-vehicle/{vehicleId}")
    @Operation(summary = "Get incidents by Vehicle ID", description = "Retrieve all incidents associated with a specific vehicle.")
    public ResponseEntity<List<IncidentResponse>> findByVehicleId(@PathVariable UUID vehicleId, Authentication authentication) {
        incidentAccessPolicy.requireOperator(authentication);
        return ResponseEntity.ok(incidentsService.findByVehicleId(vehicleId));
    }
}
