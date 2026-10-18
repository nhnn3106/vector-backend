package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.client.LastKnownLocationClient;
import iuh.fit.se.fleetservice.dto.incidents.IncidentCreateRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentResponse;
import iuh.fit.se.fleetservice.dto.incidents.IncidentUpdateDetailsRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentsStatusUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.Incidents;
import iuh.fit.se.fleetservice.entity.Tasks;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.enums.DriverConfirmationStatus;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.enums.VehicleStatus;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.exception.ResourceNotFoundException;
import iuh.fit.se.fleetservice.mapper.IncidentMapper;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.IncidentsRepository;
import iuh.fit.se.fleetservice.repository.TasksRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.service.IncidentsService;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import iuh.fit.se.fleetservice.publisher.FleetEventPublisher;
import iuh.fit.se.fleetservice.dto.event.AccidentCheckRequiredEvent;
import iuh.fit.se.fleetservice.dto.event.AccidentConfirmedEvent;

@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class IncidentsServiceImpl implements IncidentsService {

    /**
     * How long a driver has to answer the "are you OK?" prompt before a
     * suspected accident is confirmed. Overridable via
     * ACCIDENT_CONFIRMATION_WINDOW_SECONDS for local testing — never change
     * the default here, set the env var in your local config instead.
     */
    @Value("${accident.confirmation-window-seconds:30}")
    private long driverConfirmationWindowSeconds = 30;

    private final IncidentsRepository incidentsRepository;
    private final DriversRepository driversRepository;
    private final VehiclesRepository vehiclesRepository;
    private final TasksRepository tasksRepository;
    private final IncidentMapper incidentMapper;
    private final FleetEventPublisher fleetEventPublisher;
    private final LastKnownLocationClient lastKnownLocationClient;

    private static final DateTimeFormatter VN_TIME = DateTimeFormatter.ofPattern("HH:mm dd/MM")
            .withZone(ZoneId.of("Asia/Ho_Chi_Minh"));

    @Override
    public IncidentResponse create(IncidentCreateRequest request) {
        // Tài xế chỉ được tự báo Tai nạn hoặc Hỏng xe; NETWORK_ISSUE do hệ thống tự ghi.
        if (request.getIncidentType() == null) {
            request.setIncidentType(IncidentType.ACCIDENT);
        } else if (!request.getIncidentType().stopsVehicle()) {
            throw new BusinessRuleViolationException("Only ACCIDENT or BREAKDOWN incidents can be reported");
        }
        Drivers driver = getDriver(request.getDriverId());
        // The driver app only knows dispatcher-service's manifest-stop id, which
        // lives in a different id space than fleet-service's own driver_tasks —
        // it can never match getTask() here, so it never sends one. Resolve the
        // driver's current task ourselves instead, same as findActiveTask() does
        // for the auto-accident-suspicion flow.
        Tasks task = request.getTaskId() != null ? getTask(request.getTaskId()) : findActiveTask(request.getDriverId());
        Vehicles vehicle = request.getVehicleId() != null ? getVehicle(request.getVehicleId()) : null;

        if (driver.getCurrentVehicleId() == null) {
            throw new BusinessRuleViolationException("Driver must be assigned to a vehicle before reporting an incident");
        }
        if (vehicle != null && !vehicle.getId().equals(driver.getCurrentVehicleId())) {
            throw new BusinessRuleViolationException("Incident vehicle must match the driver's current vehicle");
        }

        // Driver app / driver-simulator never send vehicleId — record the
        // driver's current vehicle so the incident shows which plate was hit
        // (declareAccident() already locks that same vehicle as BROKEN).
        if (vehicle == null) {
            vehicle = getVehicle(driver.getCurrentVehicleId());
        }

        Incidents incident = incidentMapper.toEntity(request, driver, task, vehicle);
        incident.setStatus(IncidentStatus.REPORTED);

        Incidents savedIncident = incidentsRepository.save(incident);

        // AccidentConfirmedEvent (below) drives order impact, driver/vehicle
        // lockout and redispatch.
        declareAccident(savedIncident);

        return incidentMapper.toResponse(savedIncident);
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
            if (incident.getIncidentType() != null && incident.getIncidentType().stopsVehicle()) {
                releaseDriverAndVehicleAfterAccident(incident);
            }
        }
        return incidentMapper.toResponse(incidentsRepository.save(incident));
    }

    /**
     * Ops confirms the accident is handled: driver goes back to OFFLINE (not
     * AVAILABLE — they should explicitly go online again) and the vehicle
     * back to ACTIVE. Ops can still flip the vehicle to MAINTENANCE
     * afterwards through the normal vehicle endpoint if it truly needs repair.
     */
    private void releaseDriverAndVehicleAfterAccident(Incidents incident) {
        Drivers driver = incident.getDriver();
        if (driver != null && driver.getStatus() == DriverStatus.INCIDENT) {
            driver.setStatus(DriverStatus.OFFLINE);
            driversRepository.save(driver);
        }
        // Mirrors declareAccident()'s fallback: an incident reported without an
        // explicit vehicleId (e.g. the driver-simulator's accident button) was
        // still resolved against the driver's vehicle there, so it must be
        // released against that same vehicle here — otherwise the vehicle stays
        // BROKEN forever with no incident left open to resolve it through.
        Vehicles vehicle = resolveIncidentVehicle(incident, driver);
        if (vehicle != null && vehicle.getStatus() == VehicleStatus.BROKEN) {
            vehicle.setStatus(VehicleStatus.ACTIVE);
            vehiclesRepository.save(vehicle);
        }
    }

    private Vehicles resolveIncidentVehicle(Incidents incident, Drivers driver) {
        if (incident.getVehicle() != null) {
            return incident.getVehicle();
        }
        if (driver != null && driver.getCurrentVehicleId() != null) {
            return vehiclesRepository.findById(driver.getCurrentVehicleId()).orElse(null);
        }
        return null;
    }

    @Override
    public void createSuspectedAccident(UUID driverId, Double lat, Double lng) {
        boolean alreadyOpen = incidentsRepository
                .existsByDriver_IdAndIncidentTypeAndStatusNot(driverId, IncidentType.ACCIDENT, IncidentStatus.RESOLVED);
        if (alreadyOpen) {
            log.info("Driver {} already has an open accident incident; skipping duplicate suspicion.", driverId);
            return;
        }

        Drivers driver = driversRepository.findById(driverId)
                .orElseThrow(() -> new ResourceNotFoundException("Driver not found: " + driverId));
        if (driver.getStatus() != DriverStatus.BUSY) {
            log.info("Driver {} is no longer BUSY (status: {}); skipping accident suspicion.", driverId, driver.getStatus());
            return;
        }
        // Tài xế bị admin khoá đã bị đăng xuất nên mất GPS là đương nhiên, không
        // phải tai nạn - nghi vấn tai nạn sẽ tự xác nhận rồi huỷ tuyến dở, trái với
        // chủ trương không tự huỷ chuyến khi khoá tài khoản.
        if (driver.getAccountLockedAt() != null) {
            log.info("Driver {} is locked by an administrator; skipping accident suspicion.", driverId);
            return;
        }

        Vehicles vehicle = driver.getCurrentVehicleId() != null
                ? vehiclesRepository.findById(driver.getCurrentVehicleId()).orElse(null)
                : null;
        Tasks activeTask = findActiveTask(driverId);
        LocalDateTime deadline = LocalDateTime.now().plusSeconds(driverConfirmationWindowSeconds);

        Incidents incident = Incidents.builder()
                .driver(driver)
                .vehicle(vehicle)
                .task(activeTask)
                .incidentType(IncidentType.ACCIDENT)
                .status(IncidentStatus.REPORTED)
                .description("[Tự động] Nghi vấn tai nạn — tài xế mất tín hiệu quá 5 phút khi đang giao hàng.")
                .driverConfirmationStatus(DriverConfirmationStatus.PENDING)
                .driverConfirmationDeadline(deadline)
                // The driver's last good fix before it went silent (location-service
                // captures it right before the 60s soft timeout wipes the live GEO
                // point) — lets a confirmed accident hand dispatcher-service a real
                // pickup point instead of always falling back to manual handoff.
                .lat(lat)
                .lng(lng)
                .build();
        Incidents savedIncident = incidentsRepository.save(incident);

        try {
            fleetEventPublisher.publishAccidentCheckRequired(
                    AccidentCheckRequiredEvent.builder()
                            .incidentId(savedIncident.getId())
                            .driverId(driverId)
                            .deadline(deadline)
                            .timestamp(LocalDateTime.now())
                            .build()
            );
        } catch (Exception e) {
            log.error("Failed to publish AccidentCheckRequiredEvent for driver {}: {}", driverId, e.getMessage(), e);
        }
    }

    @Override
    public IncidentResponse confirmDriverSafe(UUID incidentId, UUID driverId) {
        Incidents incident = getIncident(incidentId);
        if (incident.getDriver() == null || !incident.getDriver().getId().equals(driverId)) {
            throw new BusinessRuleViolationException("Incident does not belong to this driver");
        }
        if (incident.getDriverConfirmationStatus() != DriverConfirmationStatus.PENDING) {
            throw new BusinessRuleViolationException("This incident is no longer awaiting driver confirmation");
        }

        incident.setDriverConfirmationStatus(DriverConfirmationStatus.CONFIRMED_OK);
        incident.setStatus(IncidentStatus.RESOLVED);
        incident.setResolvedAt(LocalDateTime.now());
        incident.setDescription(incident.getDescription() + "\n[Tự động] Tài xế xác nhận an toàn, huỷ nghi vấn tai nạn.");
        return incidentMapper.toResponse(incidentsRepository.save(incident));
    }

    /**
     * Runs every 5s (same cadence dispatcher-service already uses for its own
     * offer-expiry cron) looking for confirmation windows nobody answered —
     * silence is treated as confirmation of the worst case, not dismissed.
     */
    @Scheduled(fixedDelay = 5000)
    @Transactional
    public void expireUnansweredAccidentChecks() {
        LocalDateTime now = LocalDateTime.now();
        List<Incidents> pending = incidentsRepository.findByDriverConfirmationStatus(DriverConfirmationStatus.PENDING);
        for (Incidents incident : pending) {
            if (incident.getDriverConfirmationDeadline() != null && incident.getDriverConfirmationDeadline().isBefore(now)) {
                incident.setDriverConfirmationStatus(DriverConfirmationStatus.CONFIRMED_ACCIDENT);
                incidentsRepository.save(incident);
                declareAccident(incident);
            }
        }
    }

    /**
     * Shared heavy flow for a confirmed accident or a reported breakdown,
     * whichever door it came through (driver self-report, or an unanswered 30s
     * confirmation window):
     * lock the driver and vehicle out of dispatch, and hand every order this
     * driver still had in flight to dispatcher-service/order-service so they
     * can be reassigned and communicated to the customer.
     */
    private void declareAccident(Incidents incident) {
        Drivers driver = incident.getDriver();
        if (driver == null) {
            log.error("Cannot declare accident for incident {}: no driver attached.", incident.getId());
            return;
        }
        if (driver.getStatus() != DriverStatus.INCIDENT) {
            driver.setStatus(DriverStatus.INCIDENT);
            driversRepository.save(driver);
        }

        Vehicles vehicle = resolveIncidentVehicle(incident, driver);
        if (vehicle != null && vehicle.getStatus() != VehicleStatus.BROKEN) {
            vehicle.setStatus(VehicleStatus.BROKEN);
            vehiclesRepository.save(vehicle);
        }

        String locationSource = fillMissingLocation(incident, driver);

        List<UUID> orderIds = tasksRepository
                .findByDriverIdAndStatusNotIn(driver.getId(), List.of(TaskStatus.SUCCESS, TaskStatus.FAILED, TaskStatus.CANCELLED))
                .stream()
                .map(Tasks::getOrderId)
                .distinct()
                .collect(Collectors.toList());

        try {
            fleetEventPublisher.publishAccidentConfirmed(
                    AccidentConfirmedEvent.builder()
                            .incidentId(incident.getId())
                            .driverId(driver.getId())
                            .vehicleId(vehicle != null ? vehicle.getId() : null)
                            .orderIds(orderIds)
                            .description(incident.getDescription())
                            .timestamp(LocalDateTime.now())
                            .lat(incident.getLat())
                            .lng(incident.getLng())
                            .incidentType(incident.getIncidentType() != null ? incident.getIncidentType().name() : null)
                            .locationSource(locationSource)
                            .driverName(driver.getFullName())
                            .driverPhone(driver.getPhoneNumber())
                            .vehiclePlateNumber(vehicle != null ? vehicle.getPlateNumber() : null)
                            .build()
            );
        } catch (Exception e) {
            log.error("Failed to publish AccidentConfirmedEvent for incident {}: {}", incident.getId(), e.getMessage(), e);
        }
    }

    /**
     * Báo cáo không kèm toạ độ (app không lấy được GPS) thì lấy vị trí cuối
     * còn biết của tài xế ở location-service, để tài xế thay biết tới đâu lấy
     * hàng và tiền cước chia được theo quãng đường. Trả nguồn toạ độ:
     * REPORTED (sự cố đã có toạ độ), LIVE / SILENCE / HISTORY (tra lại), hoặc null nếu
     * vẫn không có — khi đó dispatcher giữ đơn chờ điều phối viên nhập điểm bàn giao.
     */
    private String fillMissingLocation(Incidents incident, Drivers driver) {
        if (incident.getLat() != null && incident.getLng() != null) {
            return "REPORTED";
        }
        var lastKnown = lastKnownLocationClient.find(driver.getId());
        String note;
        String source = null;
        if (lastKnown.isPresent()) {
            var location = lastKnown.get();
            incident.setLat(location.lat());
            incident.setLng(location.lng());
            source = location.source() != null ? location.source() : "LAST_KNOWN";
            note = "[Tự động] Báo cáo không kèm GPS — dùng vị trí cuối của tài xế"
                    + (location.recordedAt() != null ? " lúc " + VN_TIME.format(location.recordedAt()) : "") + ".";
        } else {
            note = "[Tự động] Không có vị trí GPS — điều phối viên cần nhập điểm bàn giao hàng.";
        }
        incident.setDescription(incident.getDescription() != null && !incident.getDescription().isBlank()
                ? incident.getDescription() + "\n" + note
                : note);
        incidentsRepository.save(incident);
        return source;
    }

    /** Best-effort: the task this driver is currently working, for incident context. Null is fine — not every incident maps to one task. */
    private Tasks findActiveTask(UUID driverId) {
        return tasksRepository
                .findByDriverIdAndStatusNotIn(driverId, List.of(TaskStatus.SUCCESS, TaskStatus.FAILED, TaskStatus.CANCELLED))
                .stream()
                .min(Comparator.comparing(Tasks::getSequenceOrder, Comparator.nullsLast(Comparator.naturalOrder())))
                .orElse(null);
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