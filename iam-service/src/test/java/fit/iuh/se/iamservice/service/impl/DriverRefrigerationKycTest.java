package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.event.DriverDocumentSubmittedEvent;
import fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent;
import fit.iuh.se.iamservice.dto.event.KycReviewedEvent;
import fit.iuh.se.iamservice.dto.request.DriverVehicleDocumentRequest;
import fit.iuh.se.iamservice.dto.request.VerifyRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.DriverVehicleDocument;
import fit.iuh.se.iamservice.model.Role;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import fit.iuh.se.iamservice.repository.EnterpriseRepository;
import fit.iuh.se.iamservice.repository.RoleRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.web.server.ResponseStatusException;

import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** Năng lực lạnh theo đăng kiểm qua nộp hồ sơ + duyệt KYC (PLAN_XeChuyenDung_HangDacThu.md, Phase 2). */
@ExtendWith(MockitoExtension.class)
class DriverRefrigerationKycTest {

    @Mock private DriverRepository driverRepository;
    @Mock private UserRepository userRepository;
    @Mock private DriverVehicleDocumentRepository documentRepository;
    @Mock private EnterpriseRepository enterpriseRepository;
    @Mock private RoleRepository roleRepository;
    @Mock private UserEventPublisherService publisher;

    private final UUID userId = UUID.randomUUID();
    private Driver driver;

    @BeforeEach
    void setUp() {
        driver = Driver.builder()
                .id(UUID.randomUUID())
                .user(User.builder().id(userId).build())
                .fullName("Tài xế")
                .build();
    }

    @Nested
    class Submit {
        private DriverDocumentServiceImpl service;

        @BeforeEach
        void init() {
            service = new DriverDocumentServiceImpl(driverRepository, userRepository, documentRepository, publisher);
            lenient().when(driverRepository.findByUserId(userId)).thenReturn(Optional.of(driver));
            lenient().when(documentRepository.findByDriverId(any())).thenReturn(Optional.empty());
        }

        private DriverVehicleDocumentRequest vehicle(String type) {
            DriverVehicleDocumentRequest request = new DriverVehicleDocumentRequest();
            request.setVehiclePlateNumber("51C-123.45");
            request.setVehicleType(type);
            return request;
        }

        @Test
        void frozenTruckIsStoredAsPendingRefrigeration() {
            AuthResponse response = service.submitDocuments(userId, vehicle("Ô tô tải (đông lạnh)"));

            assertEquals(200, response.getStatus());
            ArgumentCaptor<DriverVehicleDocument> saved = ArgumentCaptor.forClass(DriverVehicleDocument.class);
            verify(documentRepository).save(saved.capture());
            assertEquals("FROZEN", saved.getValue().getVehicleRefrigeration());
            assertNull(saved.getValue().getRefrigerationApproved());

            ArgumentCaptor<DriverDocumentSubmittedEvent> event = ArgumentCaptor.forClass(DriverDocumentSubmittedEvent.class);
            verify(publisher).publishDriverDocumentSubmitted(event.capture());
            assertEquals("FROZEN", event.getValue().getVehicleRefrigeration());
        }

        @Test
        void resubmittingResetsAnEarlierRefrigerationDecision() {
            DriverVehicleDocument existing = DriverVehicleDocument.builder()
                    .driver(driver).vehicleRefrigeration("CHILLED")
                    .refrigerationApproved(true).build();
            when(documentRepository.findByDriverId(driver.getId())).thenReturn(Optional.of(existing));

            service.submitDocuments(userId, vehicle("Ô tô tải (bảo ôn)"));

            assertEquals("CHILLED", existing.getVehicleRefrigeration());
            assertNull(existing.getRefrigerationApproved());
        }

        @Test
        void ordinaryTruckHasNoRefrigeration() {
            service.submitDocuments(userId, vehicle("Ô tô tải (thùng kín)"));
            ArgumentCaptor<DriverVehicleDocument> saved = ArgumentCaptor.forClass(DriverVehicleDocument.class);
            verify(documentRepository).save(saved.capture());
            assertEquals("NONE", saved.getValue().getVehicleRefrigeration());
        }

        @Test
        void motorbikeIsRejected() {
            AuthResponse response = service.submitDocuments(userId, vehicle("Mô tô hai bánh"));
            assertEquals(400, response.getStatus());
            verifyNoInteractions(documentRepository, publisher);
        }
    }

    @Nested
    class Review {
        private AdminKycServiceImpl service;
        private final UUID adminId = UUID.randomUUID();
        private DriverVehicleDocument document;

        @BeforeEach
        void init() {
            service = new AdminKycServiceImpl(driverRepository, documentRepository, enterpriseRepository,
                    userRepository, roleRepository, publisher);
            document = DriverVehicleDocument.builder().driver(driver).vehicleRefrigeration("FROZEN").build();
            lenient().when(driverRepository.findById(driver.getId())).thenReturn(Optional.of(driver));
            lenient().when(documentRepository.findByDriverId(driver.getId())).thenReturn(Optional.of(document));
            lenient().when(userRepository.findById(adminId)).thenReturn(Optional.of(User.builder().id(adminId).build()));
            lenient().when(roleRepository.findByName(RoleType.DRIVER))
                    .thenReturn(Optional.of(Role.builder().name(RoleType.DRIVER).build()));
            lenient().when(driverRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        }

        private VerifyRequest approve(Boolean refrigerationApproved, String reason) {
            return VerifyRequest.builder().status(VerifyStatus.APPROVED)
                    .refrigerationApproved(refrigerationApproved).refrigerationRejectReason(reason).build();
        }

        private DriverVerifiedEvent verifiedEvent() {
            ArgumentCaptor<DriverVerifiedEvent> event = ArgumentCaptor.forClass(DriverVerifiedEvent.class);
            verify(publisher).publishDriverVerified(event.capture());
            return event.getValue();
        }

        @Test
        void approvingAColdVehicleRequiresARefrigerationDecision() {
            ResponseStatusException error = assertThrows(ResponseStatusException.class,
                    () -> service.verifyDriver(driver.getId(), approve(null, null), adminId));
            assertEquals(400, error.getStatusCode().value());
            verifyNoInteractions(publisher);
        }

        @Test
        void rejectingRefrigerationNeedsAReason() {
            assertThrows(ResponseStatusException.class,
                    () -> service.verifyDriver(driver.getId(), approve(false, "  "), adminId));
            verifyNoInteractions(publisher);
        }

        @Test
        void confirmedRefrigerationIsPublished() {
            service.verifyDriver(driver.getId(), approve(true, null), adminId);

            assertTrue(verifiedEvent().getRefrigerationVerified());
            assertTrue(document.getRefrigerationApproved());
        }

        @Test
        void driverApprovedButRefrigerationRejectedRunsAsOrdinaryAndIsTold() {
            service.verifyDriver(driver.getId(), approve(false, "Ảnh đăng kiểm mờ"), adminId);

            assertEquals(VerifyStatus.APPROVED, driver.getVerifyStatus());
            assertEquals("APPROVED", verifiedEvent().getVerifyStatus());
            assertFalse(verifiedEvent().getRefrigerationVerified());
            assertEquals("Ảnh đăng kiểm mờ", document.getRefrigerationRejectReason());
            ArgumentCaptor<KycReviewedEvent> reviewed = ArgumentCaptor.forClass(KycReviewedEvent.class);
            verify(publisher).publishKycReviewed(reviewed.capture());
            assertTrue(reviewed.getValue().getNote().contains("Ảnh đăng kiểm mờ"), reviewed.getValue().getNote());
        }

        @Test
        void ordinaryVehicleNeedsNoRefrigerationDecision() {
            document.setVehicleRefrigeration("NONE");
            service.verifyDriver(driver.getId(), approve(null, null), adminId);
            assertNull(verifiedEvent().getRefrigerationVerified());
        }

        @Test
        void rejectingTheWholeProfileTurnsRefrigerationOff() {
            service.verifyDriver(driver.getId(),
                    VerifyRequest.builder().status(VerifyStatus.REJECTED).rejectReason("Sai CCCD").build(), adminId);
            assertFalse(verifiedEvent().getRefrigerationVerified());
        }
    }
}
