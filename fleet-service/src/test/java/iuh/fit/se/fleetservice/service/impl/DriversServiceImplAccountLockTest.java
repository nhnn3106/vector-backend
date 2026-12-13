package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.dto.drivers.DriverStatusUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.DriverVerifyStatus;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.publisher.FleetEventPublisher;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.service.DriverEventPublisherService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Tài xế bị admin khoá tài khoản (iam-service) không được bật nhận chuyến. */
@ExtendWith(MockitoExtension.class)
class DriversServiceImplAccountLockTest {

    @Mock private DriversRepository driversRepository;
    @Mock private DriverEventPublisherService driverEventPublisherService;
    @Mock private FleetEventPublisher fleetEventPublisher;
    @InjectMocks private DriversServiceImpl service;

    private Drivers lockedDriver(DriverStatus status) {
        Drivers driver = new Drivers();
        driver.setId(UUID.randomUUID());
        driver.setUserId(UUID.randomUUID());
        driver.setStatus(status);
        driver.setVerifyStatus(DriverVerifyStatus.APPROVED);
        driver.setCurrentVehicleId(UUID.randomUUID());
        driver.setAccountLockedAt(LocalDateTime.now());
        when(driversRepository.findById(driver.getId())).thenReturn(Optional.of(driver));
        lenient().when(driversRepository.save(any(Drivers.class))).thenAnswer(invocation -> invocation.getArgument(0));
        return driver;
    }

    private DriverStatusUpdateRequest to(DriverStatus status) {
        DriverStatusUpdateRequest request = new DriverStatusUpdateRequest();
        request.setStatus(status);
        return request;
    }

    @Test
    void aLockedDriverCannotGoOnline() {
        Drivers locked = lockedDriver(DriverStatus.OFFLINE);

        assertThrows(BusinessRuleViolationException.class,
                () -> service.updateStatus(locked.getId(), to(DriverStatus.AVAILABLE)));
        assertEquals(DriverStatus.OFFLINE, locked.getStatus());
    }

    @Test
    void aDriverLockedMidTripGoesOfflineWhenTheTripEnds() {
        Drivers locked = lockedDriver(DriverStatus.BUSY);

        var response = service.updateStatus(locked.getId(), to(DriverStatus.AVAILABLE));

        assertEquals(DriverStatus.OFFLINE, locked.getStatus());
        assertTrue(response.isAccountLocked());
        verify(fleetEventPublisher, never()).publishDriverStatusChanged(any());
    }

    @Test
    void aLockedDriverCanStillGoOffline() {
        Drivers locked = lockedDriver(DriverStatus.BUSY);

        service.updateStatus(locked.getId(), to(DriverStatus.OFFLINE));

        assertEquals(DriverStatus.OFFLINE, locked.getStatus());
    }

    @Test
    void aDriverAwaitingClaimLockFinishesTheTripThenGoesOffline() {
        Drivers held = lockedDriver(DriverStatus.BUSY);
        held.setAccountLockedAt(null);
        held.setDispatchHoldAt(LocalDateTime.now());

        var response = service.updateStatus(held.getId(), to(DriverStatus.AVAILABLE));

        assertEquals(DriverStatus.OFFLINE, held.getStatus());
        assertTrue(response.isDispatchHold());
        assertThrows(BusinessRuleViolationException.class,
                () -> service.updateStatus(held.getId(), to(DriverStatus.AVAILABLE)));
    }
}
