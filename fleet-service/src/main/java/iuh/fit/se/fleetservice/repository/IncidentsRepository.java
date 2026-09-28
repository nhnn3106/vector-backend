package iuh.fit.se.fleetservice.repository;

import java.util.List;
import java.util.UUID;

import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;

import iuh.fit.se.fleetservice.entity.Incidents;
import iuh.fit.se.fleetservice.enums.DriverConfirmationStatus;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;

public interface IncidentsRepository extends JpaRepository<Incidents, UUID> {
    /** Admin list shows driver/vehicle/order columns for every row — fetch them in one query. */
    @Override
    @EntityGraph(attributePaths = {"driver", "vehicle", "vehicle.vehicleCategories", "task"})
    List<Incidents> findAll();

    List<Incidents> findByDriver_Id(UUID driverId);

    List<Incidents> findByDriverConfirmationStatus(DriverConfirmationStatus driverConfirmationStatus);

    boolean existsByDriver_IdAndIncidentTypeAndStatusNot(UUID driverId, IncidentType incidentType, IncidentStatus status);

    List<Incidents> findByVehicle_Id(UUID vehicleId);

    List<Incidents> findByTask_Id(UUID taskId);

    @EntityGraph(attributePaths = {"driver", "vehicle", "vehicle.vehicleCategories", "task"})
    List<Incidents> findByStatus(IncidentStatus status);

    @EntityGraph(attributePaths = {"driver", "vehicle", "vehicle.vehicleCategories", "task"})
    List<Incidents> findByIncidentType(IncidentType incidentType);

    List<Incidents> findByDriver_IdAndIncidentTypeAndStatusNot(UUID driverId, IncidentType incidentType, IncidentStatus status);

    long countByStatus(IncidentStatus status);

    long countBySeverity(iuh.fit.se.fleetservice.enums.Severity severity);
}