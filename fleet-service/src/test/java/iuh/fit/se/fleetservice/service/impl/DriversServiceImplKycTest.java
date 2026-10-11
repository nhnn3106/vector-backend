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

import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.when;

/** Trạng thái hoạt động của tài xế theo kết quả duyệt KYC. */
@ExtendWith(MockitoExtension.class)
class DriversServiceImplKycTest {

    @Mock private DriversRepository driversRepository;
    @Mock private DriverEventPublisherService driverEventPublisherService;
    @Mock private FleetEventPublisher fleetEventPublisher;
    @InjectMocks private DriversServiceImpl service;

    private Drivers driver(DriverStatus status, DriverVerifyStatus verifyStatus) {
        Drivers driver = new Drivers();
        driver.setId(UUID.randomUUID());
        driver.setUserId(UUID.randomUUID());
        driver.setStatus(status);
        driver.setVerifyStatus(verifyStatus);
        driver.setCurrentVehicleId(UUID.randomUUID());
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
    void aDriverRevokedMidTripGoesOfflineInsteadOfStayingBusyWhenTheTripEnds() {
        Drivers revoked = driver(DriverStatus.BUSY, DriverVerifyStatus.REJECTED);

        service.updateStatus(revoked.getId(), to(DriverStatus.AVAILABLE));

        assertEquals(DriverStatus.OFFLINE, revoked.getStatus());
    }

    @Test
    void anUnapprovedDriverCannotGoOnline() {
        Drivers pending = driver(DriverStatus.OFFLINE, DriverVerifyStatus.PENDING);

        assertThrows(BusinessRuleViolationException.class,
                () -> service.updateStatus(pending.getId(), to(DriverStatus.AVAILABLE)));
        assertEquals(DriverStatus.OFFLINE, pending.getStatus());
    }

    @Test
    void anApprovedDriverFinishingATripBecomesAvailable() {
        Drivers approved = driver(DriverStatus.BUSY, DriverVerifyStatus.APPROVED);

        service.updateStatus(approved.getId(), to(DriverStatus.AVAILABLE));

        assertEquals(DriverStatus.AVAILABLE, approved.getStatus());
    }
}
