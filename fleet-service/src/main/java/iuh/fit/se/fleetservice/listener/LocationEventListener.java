package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.dto.event.DriverConnectionLostEvent;
import iuh.fit.se.fleetservice.dto.event.DriverLocationRecoveredEvent;
import iuh.fit.se.fleetservice.dto.event.IncidentReportedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.Incidents;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.enums.Severity;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.IncidentsRepository;
import iuh.fit.se.fleetservice.publisher.FleetEventPublisher;
import iuh.fit.se.fleetservice.service.IncidentsService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

@Component
public class LocationEventListener {
    private static final Logger logger = LoggerFactory.getLogger(LocationEventListener.class);

    private final DriversRepository driversRepository;
    private final IncidentsRepository incidentsRepository;
    private final FleetEventPublisher eventPublisher;
    private final IncidentsService incidentsService;

    public LocationEventListener(DriversRepository driversRepository, IncidentsRepository incidentsRepository, FleetEventPublisher eventPublisher, IncidentsService incidentsService) {
        this.driversRepository = driversRepository;
        this.incidentsRepository = incidentsRepository;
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
                logger.warn("Driver {} lost connection while BUSY. Creating network incident.", driver.getId());
                
                Incidents incident = new Incidents();
                incident.setDriver(driver);
                // incident.setVehicle(vehicle); // Omit for now or fetch vehicle if needed
                incident.setIncidentType(IncidentType.NETWORK_ISSUE);
                incident.setSeverity(Severity.HIGH);
                incident.setStatus(IncidentStatus.REPORTED);
                incident.setDescription("Tài xế mất kết nối mạng quá thời gian cho phép trong lúc đang giao hàng.");
                
                Incidents savedIncident = incidentsRepository.save(incident);
                
                // Publish incident reported event
                IncidentReportedEvent incidentEvent = new IncidentReportedEvent();
                incidentEvent.setIncidentId(savedIncident.getId());
                incidentEvent.setDriverId(savedIncident.getDriver().getId());
                incidentEvent.setTaskId(null);
                incidentEvent.setOrderId(null);
                incidentEvent.setIncidentType(savedIncident.getIncidentType().name());
                incidentEvent.setSeverity(savedIncident.getSeverity().name());
                incidentEvent.setDescription(savedIncident.getDescription());
                incidentEvent.setTimestamp(java.time.LocalDateTime.now());
                
                eventPublisher.publishIncidentReported(incidentEvent);
            } else {
                logger.info("Driver {} lost connection but is not BUSY (status: {}). Ignoring incident.", driver.getId(), driver.getStatus());
                // Optionally update status to OFFLINE if AVAILABLE
                if (driver.getStatus() == DriverStatus.AVAILABLE) {
                    driver.setStatus(DriverStatus.OFFLINE);
                    driversRepository.save(driver);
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
