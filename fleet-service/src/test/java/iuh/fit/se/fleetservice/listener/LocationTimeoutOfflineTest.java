package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.dto.event.DriverConnectionLostEvent;
import iuh.fit.se.fleetservice.dto.event.DriverStatusChangedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverStatus;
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

import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Tài xế AVAILABLE mất GPS quá 60 s: fleet tự tắt nhận chuyến và phải báo ra ngoài (để app biết). */
@ExtendWith(MockitoExtension.class)
class LocationTimeoutOfflineTest {

    @Mock private DriversRepository driversRepository;
    @Mock private IncidentsRepository incidentsRepository;
    @Mock private FleetEventPublisher eventPublisher;
    @Mock private IncidentsService incidentsService;
    @Mock private VehiclesRepository vehiclesRepository;
    @Mock private TasksRepository tasksRepository;

    private LocationEventListener listener;

    @BeforeEach
    void setUp() {
        listener = new LocationEventListener(driversRepository, incidentsRepository, eventPublisher,
                incidentsService, vehiclesRepository, tasksRepository);
    }

    private Drivers driver(DriverStatus status) {
        Drivers driver = new Drivers();
        driver.setId(UUID.randomUUID());
        driver.setUserId(UUID.randomUUID());
        driver.setStatus(status);
        when(driversRepository.findByUserId(driver.getUserId())).thenReturn(Optional.of(driver));
        return driver;
    }

    private DriverConnectionLostEvent lost(Drivers driver) {
        DriverConnectionLostEvent event = new DriverConnectionLostEvent();
        event.setDriverId(driver.getUserId().toString());
        return event;
    }

    @Test
    void availableDriverGoesOfflineAndIsAnnounced() {
        Drivers driver = driver(DriverStatus.AVAILABLE);

        listener.handleDriverConnectionLost(lost(driver));

        assertEquals(DriverStatus.OFFLINE, driver.getStatus());
        verify(driversRepository).save(driver);
        ArgumentCaptor<DriverStatusChangedEvent> captor = ArgumentCaptor.forClass(DriverStatusChangedEvent.class);
        verify(eventPublisher).publishDriverStatusChanged(captor.capture());
        assertEquals(driver.getId(), captor.getValue().getDriverId());
        assertEquals("AVAILABLE", captor.getValue().getPreviousStatus());
        assertEquals("OFFLINE", captor.getValue().getNewStatus());
        assertEquals("LOCATION_TIMEOUT", captor.getValue().getReason());
    }

    @Test
    void offlineDriverIsLeftAloneAndNothingIsAnnounced() {
        Drivers driver = driver(DriverStatus.OFFLINE);

        listener.handleDriverConnectionLost(lost(driver));

        assertEquals(DriverStatus.OFFLINE, driver.getStatus());
        verify(eventPublisher, never()).publishDriverStatusChanged(any());
    }
}
