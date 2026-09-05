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

    /**
     * Called when location-service reports a driver's GPS is fresh again.
     * Moves any of that driver's open NETWORK_ISSUE incidents from REPORTED
     * to PROCESSING and appends an auto-recovery note - it never resolves
     * them outright, since an ops person still needs to confirm there's
     * nothing else going on before closing the ticket.
     */
    void markNetworkIncidentsRecovering(UUID driverId);
}