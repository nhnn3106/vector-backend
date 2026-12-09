package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent;
import fit.iuh.se.iamservice.dto.event.KycReviewedEvent;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.DriverVehicleDocument;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.transaction.PlatformTransactionManager;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DriverDocumentExpiryMonitorTest {

    private static final LocalDate TODAY = LocalDate.of(2026, 10, 23);

    @Mock private DriverRepository driverRepository;
    @Mock private DriverVehicleDocumentRepository driverVehicleDocumentRepository;
    @Mock private UserEventPublisherService userEventPublisher;
    @Mock private PlatformTransactionManager transactionManager;

    private DriverDocumentExpiryMonitor monitor;
    private Driver driver;
    private final UUID userId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        monitor = new DriverDocumentExpiryMonitor(driverRepository, driverVehicleDocumentRepository,
                userEventPublisher, transactionManager);
        driver = Driver.builder()
                .id(UUID.randomUUID())
                .user(User.builder().id(userId).build())
                .verifyStatus(VerifyStatus.APPROVED)
                .build();
        when(driverRepository.findIdsByVerifyStatus(VerifyStatus.APPROVED)).thenReturn(List.of(driver.getId()));
        when(driverRepository.findById(driver.getId())).thenReturn(Optional.of(driver));
    }

    private void inspectionExpiresOn(LocalDate date) {
        // lenient: monitor không còn đọc đăng kiểm — test chứng minh hạn đăng kiểm không ảnh hưởng.
        org.mockito.Mockito.lenient().when(driverVehicleDocumentRepository.findByDriverId(driver.getId())).thenReturn(Optional.of(
                DriverVehicleDocument.builder().vehicleInspectionExpiryDate(DocumentExpiry.format(date)).build()));
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> publishedBroadcast() {
        ArgumentCaptor<Map<String, Object>> captor = ArgumentCaptor.forClass(Map.class);
        verify(userEventPublisher).publishNotificationBroadcast(captor.capture());
        return captor.getValue();
    }

    @Test
    void aLicenseExpiringWithinAWeekGetsTheSevenDayWarning() {
        driver.setLicenseExpiryDate(DocumentExpiry.format(TODAY.plusDays(5)));

        DriverDocumentExpiryMonitor.CheckResult result = monitor.checkAll(TODAY);

        assertEquals(new DriverDocumentExpiryMonitor.CheckResult(1, 1, 0), result);
        Map<String, Object> payload = publishedBroadcast();
        assertEquals("driver-document-expiry:%s:LICENSE:2026-10-28:7".formatted(driver.getId()), payload.get("broadcastId"));
        assertEquals(List.of(userId.toString()), payload.get("userIds"));
        assertEquals("Giấy phép lái xe sắp hết hạn", payload.get("title"));
        assertTrue(((String) payload.get("body")).contains("còn 5 ngày"));
        assertEquals(VerifyStatus.APPROVED, driver.getVerifyStatus());
    }

    @Test
    void anInspectionExpiringTodayIsNotTrackedAtAll() {
        inspectionExpiresOn(TODAY);

        monitor.checkAll(TODAY);

        verify(userEventPublisher, never()).publishNotificationBroadcast(any());
        assertEquals(VerifyStatus.APPROVED, driver.getVerifyStatus());
    }

    @Test
    void documentsFarFromExpiryOrWithoutExpiryAreLeftAlone() {
        driver.setLicenseExpiryDate("Không thời hạn");
        inspectionExpiresOn(TODAY.plusDays(31));

        DriverDocumentExpiryMonitor.CheckResult result = monitor.checkAll(TODAY);

        assertEquals(new DriverDocumentExpiryMonitor.CheckResult(1, 0, 0), result);
        verify(userEventPublisher, never()).publishNotificationBroadcast(any());
        verify(userEventPublisher, never()).publishDriverVerified(any());
    }

    @Test
    void anExpiredLicenseRevokesKycAndTellsFleetAndTheDriver() {
        driver.setLicenseExpiryDate(DocumentExpiry.format(TODAY.minusDays(1)));
        inspectionExpiresOn(TODAY.plusDays(90));

        DriverDocumentExpiryMonitor.CheckResult result = monitor.checkAll(TODAY);

        assertEquals(new DriverDocumentExpiryMonitor.CheckResult(1, 0, 1), result);
        assertEquals(VerifyStatus.REJECTED, driver.getVerifyStatus());
        assertTrue(driver.getRejectReason().contains("Giấy phép lái xe đã hết hạn (hạn đến ngày 22/10/2026)"));
        verify(driverRepository).save(driver);

        ArgumentCaptor<DriverVerifiedEvent> verified = ArgumentCaptor.forClass(DriverVerifiedEvent.class);
        verify(userEventPublisher).publishDriverVerified(verified.capture());
        assertEquals("REJECTED", verified.getValue().getVerifyStatus());
        assertEquals(userId, verified.getValue().getUserId());

        ArgumentCaptor<KycReviewedEvent> reviewed = ArgumentCaptor.forClass(KycReviewedEvent.class);
        verify(userEventPublisher).publishKycReviewed(reviewed.capture());
        assertEquals(driver.getRejectReason(), reviewed.getValue().getRejectReason());
        // Đã thu hồi thì không gửi thêm nhắc "sắp hết hạn".
        verify(userEventPublisher, never()).publishNotificationBroadcast(any());
    }
}
