package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.dto.event.DriverConnectionLostEvent;
import iuh.fit.se.fleetservice.dto.event.DriverLocationRecoveredEvent;
import iuh.fit.se.fleetservice.dto.event.DriverStatusChangedEvent;
import iuh.fit.se.fleetservice.dto.event.IncidentReportedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.Incidents;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.IncidentsRepository;
import iuh.fit.se.fleetservice.repository.TasksRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.entity.Tasks;
import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.publisher.FleetEventPublisher;
import iuh.fit.se.fleetservice.service.IncidentsService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Component
public class LocationEventListener {
    private static final Logger logger = LoggerFactory.getLogger(LocationEventListener.class);

    private final DriversRepository driversRepository;
    private final IncidentsRepository incidentsRepository;
    private final FleetEventPublisher eventPublisher;
    private final IncidentsService incidentsService;
    private final VehiclesRepository vehiclesRepository;
    private final TasksRepository tasksRepository;

    public LocationEventListener(DriversRepository driversRepository, IncidentsRepository incidentsRepository, FleetEventPublisher eventPublisher, IncidentsService incidentsService,
                                 VehiclesRepository vehiclesRepository, TasksRepository tasksRepository) {
        this.driversRepository = driversRepository;
        this.incidentsRepository = incidentsRepository;
        this.vehiclesRepository = vehiclesRepository;
        this.tasksRepository = tasksRepository;
        this.eventPublisher = eventPublisher;
        this.incidentsService = incidentsService;
    }

    @RabbitListener(queues = RabbitMQConfig.LOCATION_DRIVER_LOST_QUEUE)
    @Transactional
    public void handleDriverConnectionLost(DriverConnectionLostEvent event) {
        logger.warn("Received driver.connection.lost for driverId: {}", event.getDriverId());
        
        UUID driverUuid = UUID.fromString(event.getDriverId());
        Optional<Drivers> driverOpt = driversRepository.findByUserId(driverUuid);
        if (driverOpt.isEmpty()) {
            driverOpt = driversRepository.findById(driverUuid);
        }

        if (driverOpt.isPresent()) {
            Drivers driver = driverOpt.get();
            
            // Only create an incident if the driver was BUSY (delivering)
            if (driver.getStatus() == DriverStatus.BUSY) {
                String reason = driver.getAccountLockedAt() != null
                        // Bị admin khoá giữa chuyến => đã bị đăng xuất; báo rõ để điều phối xử lý chuyến dở.
                        ? "Tài khoản tài xế đã bị quản trị viên khoá khi đang chạy chuyến (tài xế đã bị đăng xuất). Điều phối cần liên hệ tài xế để xử lý chuyến dở."
                        : "Tài xế mất kết nối mạng quá thời gian cho phép trong lúc đang giao hàng.";

                // Một tài xế chỉ giữ MỘT sự cố mất kết nối đang mở: mất kết nối lần nữa thì mở lại
                // sự cố cũ (kể cả đang "phục hồi") và ghi thêm mốc, không tạo dòng mới mỗi lần.
                Incidents incident = incidentsRepository
                        .findByDriver_IdAndIncidentTypeAndStatusNot(driver.getId(), IncidentType.NETWORK_ISSUE, IncidentStatus.RESOLVED)
                        .stream()
                        .max(Comparator.comparing(Incidents::getCreatedAt, Comparator.nullsFirst(Comparator.naturalOrder())))
                        .orElse(null);
                if (incident != null) {
                    logger.warn("Driver {} lost connection again while BUSY. Reopening network incident {}.", driver.getId(), incident.getId());
                    incident.setStatus(IncidentStatus.REPORTED);
                    String note = "[Tự động] Tài xế mất kết nối lại lúc " + java.time.LocalDateTime.now() + ". " + reason;
                    incident.setDescription(incident.getDescription() != null && !incident.getDescription().isBlank()
                            ? incident.getDescription() + "\n" + note
                            : note);
                } else {
                    logger.warn("Driver {} lost connection while BUSY. Creating network incident.", driver.getId());
                    incident = new Incidents();
                    incident.setDriver(driver);
                    if (driver.getCurrentVehicleId() != null) {
                        vehiclesRepository.findById(driver.getCurrentVehicleId()).ifPresent(incident::setVehicle);
                    }
                    Tasks activeTask = tasksRepository
                            .findByDriverIdAndStatusNotIn(driver.getId(), List.of(TaskStatus.SUCCESS, TaskStatus.FAILED, TaskStatus.CANCELLED))
                            .stream()
                            .min(Comparator.comparing(Tasks::getSequenceOrder, Comparator.nullsLast(Comparator.naturalOrder())))
                            .orElse(null);
                    incident.setTask(activeTask);
                    incident.setIncidentType(IncidentType.NETWORK_ISSUE);
                    incident.setStatus(IncidentStatus.REPORTED);
                    incident.setDescription(reason);
                }

                Incidents savedIncident = incidentsRepository.save(incident);
                
                // Publish incident reported event
                IncidentReportedEvent incidentEvent = new IncidentReportedEvent();
                incidentEvent.setIncidentId(savedIncident.getId());
                incidentEvent.setDriverId(savedIncident.getDriver().getId());
                // Deliberately no task/order here: order-service flips any order named
                // in incident.reported to DELAYED, too heavy for a routine connection blip.
                incidentEvent.setTaskId(null);
                incidentEvent.setOrderId(null);
                incidentEvent.setIncidentType(savedIncident.getIncidentType().name());
                incidentEvent.setDescription(savedIncident.getDescription());
                incidentEvent.setTimestamp(java.time.LocalDateTime.now());
                
                eventPublisher.publishIncidentReported(incidentEvent);
            } else {
                logger.info("Driver {} lost connection but is not BUSY (status: {}). Ignoring incident.", driver.getId(), driver.getStatus());
                // AVAILABLE nhưng không còn gửi GPS: tắt nhận chuyến (dispatch cũng đã bỏ qua
                // vì vị trí cũ) và báo cho app, nếu không tài xế vẫn tưởng mình đang online.
                if (driver.getStatus() == DriverStatus.AVAILABLE) {
                    driver.setStatus(DriverStatus.OFFLINE);
                    driversRepository.save(driver);
                    eventPublisher.publishDriverStatusChanged(DriverStatusChangedEvent.builder()
                            .driverId(driver.getId())
                            .previousStatus(DriverStatus.AVAILABLE.name())
                            .newStatus(DriverStatus.OFFLINE.name())
                            .reason("LOCATION_TIMEOUT")
                            .timestamp(java.time.LocalDateTime.now())
                            .build());
                }
            }
        } else {
            logger.error("Driver not found for connection lost event: {}", event.getDriverId());
        }
    }

    @RabbitListener(queues = RabbitMQConfig.LOCATION_DRIVER_LOST_CRITICAL_QUEUE)
    @Transactional
    public void handleDriverConnectionLostCritical(DriverConnectionLostEvent event) {
        logger.warn("Received driver.connection.lost.critical (5min) for driverId: {}", event.getDriverId());

        UUID driverUuid = UUID.fromString(event.getDriverId());
        Optional<Drivers> driverOpt = driversRepository.findByUserId(driverUuid);
        if (driverOpt.isEmpty()) {
            driverOpt = driversRepository.findById(driverUuid);
        }

        if (driverOpt.isEmpty()) {
            logger.error("Driver not found for critical connection lost event: {}", event.getDriverId());
            return;
        }

        incidentsService.createSuspectedAccident(driverOpt.get().getId(), event.getLat(), event.getLng());
    }

    @RabbitListener(queues = RabbitMQConfig.LOCATION_DRIVER_RECOVERED_QUEUE)
    @Transactional
    public void handleDriverLocationRecovered(DriverLocationRecoveredEvent event) {
        logger.info("Received driver.location.recovered for driverId: {}", event.getDriverId());

        UUID driverUuid = UUID.fromString(event.getDriverId());
        Optional<Drivers> driverOpt = driversRepository.findByUserId(driverUuid);
        if (driverOpt.isEmpty()) {
            driverOpt = driversRepository.findById(driverUuid);
        }

        if (driverOpt.isEmpty()) {
            logger.error("Driver not found for location recovered event: {}", event.getDriverId());
            return;
        }

        // Only clears the ticket enough for ops to see the driver is back -
        // never auto-resolves. A driver toggling connectivity on purpose, or
        // a real device/network problem, still needs a human to close it.
        incidentsService.markNetworkIncidentsRecovering(driverOpt.get().getId());
    }
}
