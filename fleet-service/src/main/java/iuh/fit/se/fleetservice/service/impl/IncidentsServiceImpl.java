package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.dto.incidents.IncidentCreateRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentResponse;
import iuh.fit.se.fleetservice.dto.incidents.IncidentUpdateDetailsRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentsStatusUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.Incidents;
import iuh.fit.se.fleetservice.entity.Tasks;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.exception.ResourceNotFoundException;
import iuh.fit.se.fleetservice.mapper.IncidentMapper;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.IncidentsRepository;
import iuh.fit.se.fleetservice.repository.TasksRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.service.IncidentsService;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import iuh.fit.se.fleetservice.publisher.FleetEventPublisher;
import iuh.fit.se.fleetservice.dto.event.IncidentReportedEvent;

@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class IncidentsServiceImpl implements IncidentsService {

    private final IncidentsRepository incidentsRepository;
    private final DriversRepository driversRepository;
    private final VehiclesRepository vehiclesRepository;
    private final TasksRepository tasksRepository;
    private final IncidentMapper incidentMapper;
    private final FleetEventPublisher fleetEventPublisher;

    @Override
    public IncidentResponse create(IncidentCreateRequest request) {
        Drivers driver = getDriver(request.getDriverId());
        Tasks task = getTask(request.getTaskId());
        Vehicles vehicle = request.getVehicleId() != null ? getVehicle(request.getVehicleId()) : null;

        if (driver.getCurrentVehicleId() == null) {
            throw new BusinessRuleViolationException("Driver must be assigned to a vehicle before reporting an incident");
        }
        if (vehicle != null && !vehicle.getId().equals(driver.getCurrentVehicleId())) {
            throw new BusinessRuleViolationException("Incident vehicle must match the driver's current vehicle");
        }

        Incidents incident = incidentMapper.toEntity(request, driver, task, vehicle);
        incident.setStatus(IncidentStatus.REPORTED);

        Incidents savedIncident = incidentsRepository.save(incident);

        publishIncidentReportedEvent(savedIncident);

        return incidentMapper.toResponse(savedIncident);
    }

    private void publishIncidentReportedEvent(Incidents incident) {
        try {
            IncidentReportedEvent event = IncidentReportedEvent.builder()
                    .incidentId(incident.getId())
                    .taskId(incident.getTask() != null ? incident.getTask().getId() : null)
                    .orderId(incident.getTask() != null ? incident.getTask().getOrderId() : null)
                    .driverId(incident.getDriver() != null ? incident.getDriver().getId() : null)
                    .incidentType(incident.getIncidentType() != null ? incident.getIncidentType().name() : null)
                    .severity(incident.getSeverity() != null ? incident.getSeverity().name() : null)
                    .description(incident.getDescription())
                    .timestamp(LocalDateTime.now())
                    .build();
            fleetEventPublisher.publishIncidentReported(event);
        } catch (Exception e) {
            log.error("Failed to publish IncidentReportedEvent for incident {}: {}", incident.getId(), e.getMessage(), e);
        }
    }

    @Override
    public IncidentResponse updateDetails(UUID id, IncidentUpdateDetailsRequest request) {
        Incidents incident = getIncident(id);
        ensureEditable(incident);
        incidentMapper.updateDetails(incident, request);
        return incidentMapper.toResponse(incidentsRepository.save(incident));
    }

    @Override
    public IncidentResponse updateStatus(UUID id, IncidentsStatusUpdateRequest request) {
        Incidents incident = getIncident(id);
        validateTransition(incident.getStatus(), request.getIncidentStatus());
        incident.setStatus(request.getIncidentStatus());
        if (request.getIncidentStatus() == IncidentStatus.RESOLVED) {
            incident.setResolvedAt(LocalDateTime.now());
        }
        return incidentMapper.toResponse(incidentsRepository.save(incident));
    }

    @Override
    @Transactional(readOnly = true)
    public IncidentResponse findById(UUID id) {
        return incidentMapper.toResponse(getIncident(id));
    }

    @Override
    @Transactional(readOnly = true)
    public List<IncidentResponse> findAll(IncidentStatus status, IncidentType incidentType, UUID driverId, UUID taskId, UUID vehicleId) {
        if (driverId != null) {
            return findByDriverId(driverId);
        }
        if (taskId != null) {
            return findByTaskId(taskId);
        }
        if (vehicleId != null) {
            return findByVehicleId(vehicleId);
        }
        if (status != null) {
            return incidentsRepository.findByStatus(status).stream().map(incidentMapper::toResponse).toList();
        }
        if (incidentType != null) {
            return incidentsRepository.findByIncidentType(incidentType).stream().map(incidentMapper::toResponse).toList();
        }
        return incidentsRepository.findAll().stream().map(incidentMapper::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<IncidentResponse> findByDriverId(UUID driverId) {
        return incidentsRepository.findByDriver_Id(driverId).stream().map(incidentMapper::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<IncidentResponse> findByTaskId(UUID taskId) {
        return incidentsRepository.findByTask_Id(taskId).stream().map(incidentMapper::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<IncidentResponse> findByVehicleId(UUID vehicleId) {
        return incidentsRepository.findByVehicle_Id(vehicleId).stream().map(incidentMapper::toResponse).toList();
    }

    @Override
    public void markNetworkIncidentsRecovering(UUID driverId) {
        List<Incidents> openNetworkIncidents = incidentsRepository
                .findByDriver_IdAndIncidentTypeAndStatusNot(driverId, IncidentType.NETWORK_ISSUE, IncidentStatus.RESOLVED);

        if (openNetworkIncidents.isEmpty()) {
            return;
        }

        String note = "[Tự động] Tài xế đã kết nối lại lúc " + LocalDateTime.now() + ".";
        for (Incidents incident : openNetworkIncidents) {
            if (incident.getStatus() == IncidentStatus.REPORTED) {
                incident.setStatus(IncidentStatus.PROCESSING);
            }
            incident.setDescription(
                    incident.getDescription() != null && !incident.getDescription().isBlank()
                            ? incident.getDescription() + "\n" + note
                            : note
            );
            incidentsRepository.save(incident);
            log.info("Auto-marked NETWORK_ISSUE incident {} as recovering for driver {}", incident.getId(), driverId);
        }
    }

    private Incidents getIncident(UUID id) {
        return incidentsRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Incident not found: " + id));
    }

    private Drivers getDriver(UUID driverId) {
        return driversRepository.findById(driverId)
                .orElseThrow(() -> new ResourceNotFoundException("Driver not found: " + driverId));
    }

    private Vehicles getVehicle(UUID vehicleId) {
        return vehiclesRepository.findById(vehicleId)
                .orElseThrow(() -> new ResourceNotFoundException("Vehicle not found: " + vehicleId));
    }

    private Tasks getTask(UUID taskId) {
        return tasksRepository.findById(taskId)
                .orElseThrow(() -> new ResourceNotFoundException("Task not found: " + taskId));
    }

    private void ensureEditable(Incidents incident) {
        if (incident.getStatus() == IncidentStatus.RESOLVED) {
            throw new BusinessRuleViolationException("Resolved incident cannot be edited");
        }
    }

    private void validateTransition(IncidentStatus current, IncidentStatus next) {
        if (current == next) {
            return;
        }
        if (current == IncidentStatus.RESOLVED) {
            throw new BusinessRuleViolationException("Resolved incident cannot change status");
        }

        boolean allowed = switch (current) {
            case REPORTED -> next == IncidentStatus.PROCESSING || next == IncidentStatus.RESOLVED;
            case PROCESSING -> next == IncidentStatus.RESOLVED;
            default -> false;
        };

        if (!allowed) {
            throw new BusinessRuleViolationException("Invalid incident status transition from " + current + " to " + next);
        }
    }
}