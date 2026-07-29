package iuh.fit.se.fleetservice.service;

import java.util.List;
import java.util.UUID;

import iuh.fit.se.fleetservice.dto.incidents.IncidentCreateRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentResponse;
import iuh.fit.se.fleetservice.dto.incidents.IncidentUpdateDetailsRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentsStatusUpdateRequest;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;

public interface IncidentsService {
    IncidentResponse create(IncidentCreateRequest request);

    IncidentResponse updateDetails(UUID id, IncidentUpdateDetailsRequest request);

    IncidentResponse updateStatus(UUID id, IncidentsStatusUpdateRequest request);

    IncidentResponse findById(UUID id);

    List<IncidentResponse> findAll(IncidentStatus status, IncidentType incidentType, UUID driverId, UUID taskId, UUID vehicleId);

    List<IncidentResponse> findByDriverId(UUID driverId);

    List<IncidentResponse> findByTaskId(UUID taskId);

    List<IncidentResponse> findByVehicleId(UUID vehicleId);
}