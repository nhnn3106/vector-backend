package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.request.DriverVehicleDocumentRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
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
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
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
        return request;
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
}
