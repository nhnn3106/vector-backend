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

    /**
     * Called when location-service reports a driver has been silent for 5
     * minutes while BUSY. Opens a PENDING confirmation window (30s) on the
     * driver's app instead of declaring the accident outright — a dead phone
     * or a dropped connection is more common than a real accident.
     */
    /** lat/lng are the driver's last known fix before going silent — null when it was never captured. */
    void createSuspectedAccident(UUID driverId, Double lat, Double lng);

    /** Driver taps "I'm OK" within the confirmation window — cancels the suspicion, no heavy flow. */
    IncidentResponse confirmDriverSafe(UUID incidentId, UUID driverId);
}