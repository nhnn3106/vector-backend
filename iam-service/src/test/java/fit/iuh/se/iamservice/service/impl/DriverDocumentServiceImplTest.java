package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.request.DriverVehicleDocumentRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.DocumentExpiry;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DriverDocumentServiceImplTest {

    @Mock private DriverRepository driverRepository;
    @Mock private UserRepository userRepository;
    @Mock private DriverVehicleDocumentRepository driverVehicleDocumentRepository;
    @Mock private UserEventPublisherService userEventPublisherService;
    @InjectMocks private DriverDocumentServiceImpl service;

    private final UUID userId = UUID.randomUUID();
    private Driver driver;

    @BeforeEach
    void setUp() {
        driver = Driver.builder()
                .id(UUID.randomUUID())
                .user(User.builder().id(userId).displayName("Old Name").build())
                .fullName("Old Name")
                .nationalId("079000000001")
                .licenseNumber("790000000001")
                .licenseClass("B2")
                .build();
        when(driverRepository.findByUserId(userId)).thenReturn(Optional.of(driver));
        lenient().when(driverVehicleDocumentRepository.findByDriverId(any())).thenReturn(Optional.empty());
    }

    private DriverVehicleDocumentRequest resubmission() {
        DriverVehicleDocumentRequest request = new DriverVehicleDocumentRequest();
        request.setFullName("NGUYEN VAN MOI");
        request.setNationalId("079000000999");
        request.setLicenseNumber("790000000999");
        request.setLicenseClass("C");
        request.setLicenseImageUrl("https://bucket/driver-licenses/new.jpg");
        request.setNationalIdFrontImageUrl("https://bucket/driver-national-ids/front.jpg");
        request.setNationalIdBackImageUrl("https://bucket/driver-national-ids/back.jpg");
        request.setLicenseExpiryDate(daysFromToday(365));
        request.setVehicleInspectionExpiryDate(daysFromToday(90));
        return request;
    }

    private static String daysFromToday(int days) {
        return DocumentExpiry.format(DocumentExpiry.today().plusDays(days));
    }

    @Test
    void resubmittingARejectedProfileReturnsItToPendingWithTheCorrectedIdentity() {
        driver.setVerifyStatus(VerifyStatus.REJECTED);
        driver.setRejectReason("Ảnh mờ");
        driver.setVerifiedAt(Instant.now());

        AuthResponse response = service.submitDocuments(userId, resubmission());

        assertEquals(200, response.getStatus());
        assertEquals(VerifyStatus.PENDING, driver.getVerifyStatus());
        assertNull(driver.getRejectReason());
        assertNull(driver.getVerifiedAt());
        assertEquals("NGUYEN VAN MOI", driver.getFullName());
        assertEquals("079000000999", driver.getNationalId());
        assertEquals("790000000999", driver.getLicenseNumber());
        assertEquals("C", driver.getLicenseClass());
    }

    @Test
    void anApprovedDriverCannotChangeTheirIdentityThroughDocumentSubmission() {
        driver.setVerifyStatus(VerifyStatus.APPROVED);

        AuthResponse response = service.submitDocuments(userId, resubmission());

        assertEquals(200, response.getStatus());
        assertEquals(VerifyStatus.APPROVED, driver.getVerifyStatus());
        assertEquals("Old Name", driver.getFullName());
        assertEquals("079000000001", driver.getNationalId());
        assertEquals("790000000001", driver.getLicenseNumber());
    }

    @Test
    void aNationalIdAlreadyUsedByAnotherDriverIsRefused() {
        driver.setVerifyStatus(VerifyStatus.REJECTED);
        when(driverRepository.findByNationalId("079000000999"))
                .thenReturn(Optional.of(Driver.builder().id(UUID.randomUUID()).build()));

        AuthResponse response = service.submitDocuments(userId, resubmission());

        assertEquals(400, response.getStatus());
        assertEquals(VerifyStatus.REJECTED, driver.getVerifyStatus());
        assertEquals("079000000001", driver.getNationalId());
    }

    @Test
    void cccdPhotosAndDocumentExpiryDatesAreStoredWithTheSubmission() {
        driver.setVerifyStatus(VerifyStatus.REJECTED);
        DriverVehicleDocumentRequest request = resubmission();
        request.setLicenseExpiryDate("Không thời hạn");
        request.setVehicleInspectionExpiryDate("5/1/2099");

        AuthResponse response = service.submitDocuments(userId, request);

        assertEquals(200, response.getStatus());
        assertEquals("https://bucket/driver-national-ids/front.jpg", driver.getNationalIdFrontUrl());
        assertEquals("https://bucket/driver-national-ids/back.jpg", driver.getNationalIdBackUrl());
        assertEquals("Không thời hạn", driver.getLicenseExpiryDate());
        verify(driverVehicleDocumentRepository).save(org.mockito.ArgumentMatchers.argThat(
                document -> "05/01/2099".equals(document.getVehicleInspectionExpiryDate())));
    }

    @Test
    void aSubmissionWithoutBothCccdPhotosIsRefused() {
        driver.setVerifyStatus(VerifyStatus.REJECTED);
        DriverVehicleDocumentRequest request = resubmission();
        request.setNationalIdBackImageUrl(" ");

        AuthResponse response = service.submitDocuments(userId, request);

        assertEquals(400, response.getStatus());
        assertEquals(VerifyStatus.REJECTED, driver.getVerifyStatus());
        verify(driverRepository, never()).save(any());
    }

    @Test
    void anExpiredDriverLicenseIsRefused() {
        driver.setVerifyStatus(VerifyStatus.REJECTED);
        DriverVehicleDocumentRequest request = resubmission();
        request.setLicenseExpiryDate(daysFromToday(-1));

        AuthResponse response = service.submitDocuments(userId, request);

        assertEquals(400, response.getStatus());
        assertTrue(response.getMessage().contains("Giấy phép lái xe đã hết hạn"));
        verify(driverRepository, never()).save(any());
    }

    @Test
    void aLicenseExpiringTodayIsStillAccepted() {
        driver.setVerifyStatus(VerifyStatus.REJECTED);
        DriverVehicleDocumentRequest request = resubmission();
        request.setLicenseExpiryDate(daysFromToday(0));

        assertEquals(200, service.submitDocuments(userId, request).getStatus());
    }

    @Test
    void anExpiredInspectionCertificateIsRefused() {
        driver.setVerifyStatus(VerifyStatus.REJECTED);
        DriverVehicleDocumentRequest request = resubmission();
        request.setVehicleInspectionExpiryDate(daysFromToday(-30));

        AuthResponse response = service.submitDocuments(userId, request);

        assertEquals(400, response.getStatus());
        assertTrue(response.getMessage().contains("Giấy đăng kiểm đã hết hạn"));
        verify(driverRepository, never()).save(any());
    }

    @Test
    void missingOrUnreadableExpiryDatesAreRefused() {
        driver.setVerifyStatus(VerifyStatus.REJECTED);
        DriverVehicleDocumentRequest noLicenseExpiry = resubmission();
        noLicenseExpiry.setLicenseExpiryDate(null);
        DriverVehicleDocumentRequest badInspection = resubmission();
        badInspection.setVehicleInspectionExpiryDate("31/02/2030");
        DriverVehicleDocumentRequest inspectionWithoutDate = resubmission();
        inspectionWithoutDate.setVehicleInspectionExpiryDate("Không thời hạn");

        assertEquals(400, service.submitDocuments(userId, noLicenseExpiry).getStatus());
        assertEquals(400, service.submitDocuments(userId, badInspection).getStatus());
        assertEquals(400, service.submitDocuments(userId, inspectionWithoutDate).getStatus());
    }
}
