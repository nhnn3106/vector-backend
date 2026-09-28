package iuh.fit.se.fleetservice.mapper;

import iuh.fit.se.fleetservice.dto.incidents.IncidentCreateRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentResponse;
import iuh.fit.se.fleetservice.dto.incidents.IncidentUpdateDetailsRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.Incidents;
import iuh.fit.se.fleetservice.entity.Tasks;
import iuh.fit.se.fleetservice.entity.Vehicles;
import org.springframework.stereotype.Component;

@Component
public class IncidentMapper {

    public Incidents toEntity(IncidentCreateRequest request, Drivers driver, Tasks task, Vehicles vehicle) {
        return Incidents.builder()
                .driver(driver)
                .task(task)
                .vehicle(vehicle)
                .incidentType(request.getIncidentType())
                .severity(request.getSeverity())
                .description(request.getDescription())
                .lat(request.getLat())
                .lng(request.getLng())
                .evidenceImages(request.getEvidenceImages())
                .build();
    }

    public IncidentResponse toResponse(Incidents incident) {
        Drivers driver = incident.getDriver();
        Vehicles vehicle = incident.getVehicle();
        Tasks task = incident.getTask();
        return IncidentResponse.builder()
                .id(incident.getId())
                .driverId(driver != null ? driver.getId() : null)
                .driverName(driver != null ? driver.getFullName() : null)
                .driverPhone(driver != null ? driver.getPhoneNumber() : null)
                .driverNationalId(driver != null ? driver.getNationalId() : null)
                .vehicleId(vehicle != null ? vehicle.getId() : null)
                .vehiclePlateNumber(vehicle != null ? vehicle.getPlateNumber() : null)
                .vehicleBrand(vehicle != null ? vehicle.getBrand() : null)
                .vehicleType(vehicle != null && vehicle.getVehicleCategories() != null
                        ? vehicle.getVehicleCategories().getVehicleType() : null)
                .taskId(task != null ? task.getId() : null)
                .orderId(task != null ? task.getOrderId() : null)
                .incidentType(incident.getIncidentType())
                .severity(incident.getSeverity())
                .description(incident.getDescription())
                .lat(incident.getLat())
                .lng(incident.getLng())
                .evidenceImages(incident.getEvidenceImages())
                .status(incident.getStatus())
                .createdAt(incident.getCreatedAt())
                .resolvedAt(incident.getResolvedAt())
                .driverConfirmationStatus(incident.getDriverConfirmationStatus())
                .driverConfirmationDeadline(incident.getDriverConfirmationDeadline())
                .build();
    }

    public void updateDetails(Incidents incident, IncidentUpdateDetailsRequest request) {
        if (request.getSeverity() != null) {
            incident.setSeverity(request.getSeverity());
        }
        if (request.getDescription() != null) {
            incident.setDescription(request.getDescription());
        }
        if (request.getEvidenceImages() != null) {
            incident.setEvidenceImages(request.getEvidenceImages());
        }
    }
}