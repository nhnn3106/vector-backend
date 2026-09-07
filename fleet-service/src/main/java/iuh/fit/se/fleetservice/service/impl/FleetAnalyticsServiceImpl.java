package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.dto.analytics.*;
import iuh.fit.se.fleetservice.enums.*;
import iuh.fit.se.fleetservice.repository.*;
import iuh.fit.se.fleetservice.service.FleetAnalyticsService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class FleetAnalyticsServiceImpl implements FleetAnalyticsService {

    private final TasksRepository tasksRepository;
    private final DriversRepository driversRepository;
    private final VehiclesRepository vehiclesRepository;
    private final IncidentsRepository incidentsRepository;

    @Override
    public FleetAnalyticsResponse getAnalytics() {
        // Task Metrics
        long assignedTasks = tasksRepository.countByStatus(TaskStatus.ASSIGNED);
        long enRouteTasks = tasksRepository.countByStatus(TaskStatus.EN_ROUTE);
        long arrivedTasks = tasksRepository.countByStatus(TaskStatus.ARRIVED);
        long successTasks = tasksRepository.countByStatus(TaskStatus.SUCCESS);
        long failedTasks = tasksRepository.countByStatus(TaskStatus.FAILED);
        long cancelledTasks = tasksRepository.countByStatus(TaskStatus.CANCELLED);
        long totalTasks = tasksRepository.count();

        TaskMetricsDto taskMetrics = TaskMetricsDto.builder()
                .totalTasks(totalTasks)
                .assignedTasks(assignedTasks)
                .enRouteTasks(enRouteTasks)
                .arrivedTasks(arrivedTasks)
                .successTasks(successTasks)
                .failedTasks(failedTasks)
                .cancelledTasks(cancelledTasks)
                .build();

        // Fleet Metrics
        long totalDrivers = driversRepository.count();
        long activeDrivers = driversRepository.countByStatus(DriverStatus.BUSY);
        long idleDrivers = driversRepository.countByStatus(DriverStatus.AVAILABLE);
        long suspendedDrivers = driversRepository.countByStatus(DriverStatus.OFFLINE);
        long incidentDrivers = driversRepository.countByStatus(DriverStatus.INCIDENT);

        long totalVehicles = vehiclesRepository.count();
        long activeVehicles = vehiclesRepository.countByStatus(VehicleStatus.ACTIVE);
        long maintenanceVehicles = vehiclesRepository.countByStatus(VehicleStatus.MAINTENANCE);
        long brokenVehicles = vehiclesRepository.countByStatus(VehicleStatus.BROKEN);

        FleetMetricsDto fleetMetrics = FleetMetricsDto.builder()
                .totalDrivers(totalDrivers)
                .activeDrivers(activeDrivers)
                .idleDrivers(idleDrivers)
                .suspendedDrivers(suspendedDrivers)
                .incidentDrivers(incidentDrivers)
                .totalVehicles(totalVehicles)
                .activeVehicles(activeVehicles)
                .availableVehicles(idleDrivers)
                .maintenanceVehicles(maintenanceVehicles + brokenVehicles)
                .build();

        // Incident Metrics
        long totalIncidents = incidentsRepository.count();
        long reportedIncidents = incidentsRepository.countByStatus(IncidentStatus.REPORTED);
        long processingIncidents = incidentsRepository.countByStatus(IncidentStatus.PROCESSING);
        long resolvedIncidents = incidentsRepository.countByStatus(IncidentStatus.RESOLVED);

        long lowSeverity = incidentsRepository.countBySeverity(Severity.LOW);
        long mediumSeverity = incidentsRepository.countBySeverity(Severity.MEDIUM);
        long highSeverity = incidentsRepository.countBySeverity(Severity.HIGH);
        long criticalSeverity = incidentsRepository.countBySeverity(Severity.CRITICAL);

        IncidentMetricsDto incidentMetrics = IncidentMetricsDto.builder()
                .totalIncidents(totalIncidents)
                .reportedIncidents(reportedIncidents)
                .processingIncidents(processingIncidents)
                .resolvedIncidents(resolvedIncidents)
                .lowSeverityIncidents(lowSeverity)
                .mediumSeverityIncidents(mediumSeverity)
                .highSeverityIncidents(highSeverity)
                .criticalSeverityIncidents(criticalSeverity)
                .build();

        return FleetAnalyticsResponse.builder()
                .taskMetrics(taskMetrics)
                .fleetMetrics(fleetMetrics)
                .incidentMetrics(incidentMetrics)
                .generatedAt(LocalDateTime.now())
                .build();
    }
}
