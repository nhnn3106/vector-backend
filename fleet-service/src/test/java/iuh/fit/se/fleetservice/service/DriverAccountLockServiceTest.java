package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.dto.event.UserAccountLockChangedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DriverAccountLockServiceTest {

    @Mock private DriversRepository driversRepository;
    @InjectMocks private DriverAccountLockService service;

    private Drivers driver(UUID userId, DriverStatus status) {
        Drivers driver = new Drivers();
        driver.setId(UUID.randomUUID());
        driver.setUserId(userId);
        driver.setStatus(status);
        when(driversRepository.findByUserId(userId)).thenReturn(Optional.of(driver));
        return driver;
    }

    private UserAccountLockChangedEvent event(UUID userId, boolean locked) {
        return UserAccountLockChangedEvent.builder().userId(userId).locked(locked).reason("Gian lận").build();
    }

    @Test
    void lockingAnIdleDriverTakesThemOffline() {
        UUID userId = UUID.randomUUID();
        Drivers driver = driver(userId, DriverStatus.AVAILABLE);

        assertEquals(DriverAccountLockService.Result.LOCKED, service.apply(event(userId, true)));

        assertEquals(DriverStatus.OFFLINE, driver.getStatus());
        assertNotNull(driver.getAccountLockedAt());
        verify(driversRepository).save(driver);
    }

    @Test
    void lockingADriverMidTripKeepsTheTripRunning() {
        UUID userId = UUID.randomUUID();
        Drivers driver = driver(userId, DriverStatus.BUSY);

        assertEquals(DriverAccountLockService.Result.LOCKED_ON_ACTIVE_TRIP, service.apply(event(userId, true)));

        assertEquals(DriverStatus.BUSY, driver.getStatus());
        assertNotNull(driver.getAccountLockedAt());
    }

    @Test
    void unlockingClearsTheFlagButDoesNotPutTheDriverOnline() {
        UUID userId = UUID.randomUUID();
        Drivers driver = driver(userId, DriverStatus.OFFLINE);
        driver.setAccountLockedAt(LocalDateTime.now());

        assertEquals(DriverAccountLockService.Result.UNLOCKED, service.apply(event(userId, false)));

        assertNull(driver.getAccountLockedAt());
        assertEquals(DriverStatus.OFFLINE, driver.getStatus());
    }

    @Test
    void accountsWithoutADriverProfileAreIgnored() {
        UUID userId = UUID.randomUUID();
        when(driversRepository.findByUserId(userId)).thenReturn(Optional.empty());

        assertEquals(DriverAccountLockService.Result.IGNORED_NOT_A_DRIVER, service.apply(event(userId, true)));
        verify(driversRepository, never()).save(any());
    }

    @Test
    void aRepeatedLockIsIgnored() {
        UUID userId = UUID.randomUUID();
        Drivers driver = driver(userId, DriverStatus.OFFLINE);
        driver.setAccountLockedAt(LocalDateTime.now());

        assertEquals(DriverAccountLockService.Result.IGNORED_DUPLICATE, service.apply(event(userId, true)));
        verify(driversRepository, never()).save(any());
    }
}
