package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.dto.event.DriverConnectionLostEvent;
import iuh.fit.se.fleetservice.dto.event.IncidentReportedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.Incidents;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.publisher.FleetEventPublisher;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.IncidentsRepository;
import iuh.fit.se.fleetservice.repository.TasksRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.service.IncidentsService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Tài xế BUSY mất kết nối nhiều lần: chỉ có một sự cố NETWORK_ISSUE đang mở (D2, 21/11/2026). */
@ExtendWith(MockitoExtension.class)
class NetworkIncidentDedupTest {

    @Mock private DriversRepository driversRepository;
    @Mock private IncidentsRepository incidentsRepository;
    @Mock private FleetEventPublisher eventPublisher;
    @Mock private IncidentsService incidentsService;
    @Mock private VehiclesRepository vehiclesRepository;
    @Mock private TasksRepository tasksRepository;

    private LocationEventListener listener;
    private Drivers driver;

    @BeforeEach
    void setUp() {
        listener = new LocationEventListener(driversRepository, incidentsRepository, eventPublisher,
                incidentsService, vehiclesRepository, tasksRepository);
        driver = new Drivers();
        driver.setId(UUID.randomUUID());
        driver.setUserId(UUID.randomUUID());
        driver.setStatus(DriverStatus.BUSY);
        when(driversRepository.findByUserId(driver.getUserId())).thenReturn(Optional.of(driver));
        when(incidentsRepository.save(any(Incidents.class))).thenAnswer(invocation -> {
            Incidents saved = invocation.getArgument(0);
            if (saved.getId() == null) saved.setId(UUID.randomUUID());
            return saved;
        });
    }

    private DriverConnectionLostEvent lost() {
        DriverConnectionLostEvent event = new DriverConnectionLostEvent();
        event.setDriverId(driver.getUserId().toString());
        return event;
    }

    private Incidents openNetworkIncident(IncidentStatus status, LocalDateTime createdAt) {
        Incidents incident = new Incidents();
        incident.setId(UUID.randomUUID());
        incident.setDriver(driver);
        incident.setIncidentType(IncidentType.NETWORK_ISSUE);
        incident.setStatus(status);
        incident.setCreatedAt(createdAt);
        incident.setDescription("Tài xế mất kết nối mạng quá thời gian cho phép trong lúc đang giao hàng.");
        return incident;
    }

    @Test
    void firstLossCreatesOneIncident() {
        when(incidentsRepository.findByDriver_IdAndIncidentTypeAndStatusNot(driver.getId(), IncidentType.NETWORK_ISSUE, IncidentStatus.RESOLVED))
                .thenReturn(List.of());
        when(tasksRepository.findByDriverIdAndStatusNotIn(any(), anyList())).thenReturn(List.of());

        listener.handleDriverConnectionLost(lost());

        ArgumentCaptor<Incidents> saved = ArgumentCaptor.forClass(Incidents.class);
        verify(incidentsRepository).save(saved.capture());
        assertEquals(IncidentType.NETWORK_ISSUE, saved.getValue().getIncidentType());
        assertEquals(IncidentStatus.REPORTED, saved.getValue().getStatus());
        verify(eventPublisher).publishIncidentReported(any(IncidentReportedEvent.class));
    }

    @Test
    void repeatedLossReopensTheNewestOpenIncidentInsteadOfAddingRows() {
        Incidents older = openNetworkIncident(IncidentStatus.PROCESSING, LocalDateTime.now().minusHours(2));
        Incidents recovering = openNetworkIncident(IncidentStatus.PROCESSING, LocalDateTime.now().minusMinutes(10));
        when(incidentsRepository.findByDriver_IdAndIncidentTypeAndStatusNot(driver.getId(), IncidentType.NETWORK_ISSUE, IncidentStatus.RESOLVED))
                .thenReturn(List.of(older, recovering));

        listener.handleDriverConnectionLost(lost());

        ArgumentCaptor<Incidents> saved = ArgumentCaptor.forClass(Incidents.class);
        verify(incidentsRepository).save(saved.capture());
        assertSame(recovering, saved.getValue());
        assertEquals(IncidentStatus.REPORTED, recovering.getStatus());
        assertTrue(recovering.getDescription().contains("[Tự động] Tài xế mất kết nối lại lúc"));
        verify(tasksRepository, never()).findByDriverIdAndStatusNotIn(any(), anyList());

        ArgumentCaptor<IncidentReportedEvent> event = ArgumentCaptor.forClass(IncidentReportedEvent.class);
        verify(eventPublisher).publishIncidentReported(event.capture());
        assertEquals(recovering.getId(), event.getValue().getIncidentId());
        assertEquals("NETWORK_ISSUE", event.getValue().getIncidentType());
    }
}
