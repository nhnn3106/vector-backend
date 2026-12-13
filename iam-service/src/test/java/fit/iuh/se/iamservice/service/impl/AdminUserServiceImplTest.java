package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.event.UserAccountLockChangedEvent;
import fit.iuh.se.iamservice.dto.request.AdminAccountLockRequest;
import fit.iuh.se.iamservice.dto.response.AdminUserDetailResponse;
import fit.iuh.se.iamservice.dto.response.AdminUserSummaryResponse;
import fit.iuh.se.iamservice.enums.AdminAccountStatus;
import fit.iuh.se.iamservice.enums.LoginType;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.model.AuditLog;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.model.Role;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.AdminUserRepository;
import fit.iuh.se.iamservice.repository.AuditLogRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import fit.iuh.se.iamservice.repository.SessionRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.AuthService;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class AdminUserServiceImplTest {

    @Mock
    private AdminUserRepository adminUserRepository;
    @Mock
    private UserRepository userRepository;
    @Mock
    private SessionRepository sessionRepository;
    @Mock
    private DriverVehicleDocumentRepository driverVehicleDocumentRepository;
    @Mock
    private AuditLogRepository auditLogRepository;
    @Mock
    private AuthService authService;
    @Mock
    private UserEventPublisherService userEventPublisher;

    private AdminUserServiceImpl service;

    private final UUID adminId = UUID.randomUUID();
    private User admin;

    @BeforeEach
    void setUp() {
        service = new AdminUserServiceImpl(adminUserRepository, userRepository, sessionRepository,
                driverVehicleDocumentRepository, auditLogRepository, authService, userEventPublisher);
        admin = user(adminId, RoleType.SUPER_ADMIN);
        admin.setDisplayName("Vector Administrator");
    }

    @Test
    void lockingADriverStoresTheReasonRevokesSessionsAuditsAndNotifiesFleet() {
        UUID driverUserId = UUID.randomUUID();
        User driverUser = user(driverUserId, RoleType.DRIVER);
        driverUser.setFailedLoginAttempts(3);
        driverUser.setDriverProfile(Driver.builder().id(UUID.randomUUID()).user(driverUser)
                .fullName("Nguyễn Văn Tài").verifyStatus(VerifyStatus.APPROVED).build());
        when(userRepository.findById(driverUserId)).thenReturn(Optional.of(driverUser));
        when(userRepository.findById(adminId)).thenReturn(Optional.of(admin));
        when(sessionRepository.findByUser_Id(driverUserId)).thenReturn(List.of());
        when(driverVehicleDocumentRepository.findByDriverId(any())).thenReturn(Optional.empty());

        AdminUserDetailResponse detail = service.lockUser(driverUserId,
                new AdminAccountLockRequest("  Gian lận COD nhiều lần  ", null), adminId);

        assertEquals(UserStatus.LOCKED, driverUser.getStatus());
        assertNotNull(driverUser.getAdminLockedAt());
        assertEquals("Gian lận COD nhiều lần", driverUser.getAdminLockReason());
        assertEquals(adminId, driverUser.getAdminLockedBy());
        assertEquals(0, driverUser.getFailedLoginAttempts());
        assertEquals("LOCKED", detail.getAccount().getAccountStatus());
        assertEquals("DRIVER", detail.getAccount().getAccountType());
        assertEquals("Vector Administrator", detail.getLockedByName());
        verify(userRepository).save(driverUser);
        verify(authService).revokeAllSessions(driverUserId);

        ArgumentCaptor<AuditLog> audit = ArgumentCaptor.forClass(AuditLog.class);
        verify(auditLogRepository).save(audit.capture());
        assertEquals("ACCOUNT_LOCKED", audit.getValue().getAction());
        assertEquals("USER", audit.getValue().getTargetType());
        assertEquals(driverUserId, audit.getValue().getTargetId());
        assertEquals("Gian lận COD nhiều lần", audit.getValue().getMetadata());
        assertEquals(admin, audit.getValue().getActorUser());

        ArgumentCaptor<UserAccountLockChangedEvent> event = ArgumentCaptor.forClass(UserAccountLockChangedEvent.class);
        verify(userEventPublisher).publishAccountLockChanged(event.capture());
        assertTrue(event.getValue().isLocked());
        assertEquals(driverUserId, event.getValue().getUserId());
        assertEquals(List.of("DRIVER"), event.getValue().getRoles());
        assertEquals(adminId, event.getValue().getActorUserId());
    }

    @Test
    void lockRequiresAReason() {
        UUID targetId = UUID.randomUUID();
        ResponseStatusException error = assertThrows(ResponseStatusException.class,
                () -> service.lockUser(targetId, new AdminAccountLockRequest("   ", null), adminId));
        assertEquals(HttpStatus.BAD_REQUEST, error.getStatusCode());
        assertEquals("Vui lòng nhập lý do khoá tài khoản.", error.getReason());
        verify(authService, never()).revokeAllSessions(any());
    }

    @Test
    void adminCannotLockThemselves() {
        ResponseStatusException error = assertThrows(ResponseStatusException.class,
                () -> service.lockUser(adminId, new AdminAccountLockRequest("Thử", null), adminId));
        assertEquals(HttpStatus.BAD_REQUEST, error.getStatusCode());
        verify(authService, never()).revokeAllSessions(any());
    }

    @Test
    void anotherSuperAdminCannotBeLocked() {
        UUID otherAdminId = UUID.randomUUID();
        when(userRepository.findById(otherAdminId)).thenReturn(Optional.of(user(otherAdminId, RoleType.SUPER_ADMIN)));

        ResponseStatusException error = assertThrows(ResponseStatusException.class,
                () -> service.lockUser(otherAdminId, new AdminAccountLockRequest("Nghỉ việc", null), adminId));

        assertEquals(HttpStatus.FORBIDDEN, error.getStatusCode());
        verify(userRepository, never()).save(any());
        verify(authService, never()).revokeAllSessions(any());
        verify(userEventPublisher, never()).publishAccountLockChanged(any());
    }

    @Test
    void lockingAnAlreadyLockedAccountIsAConflict() {
        UUID targetId = UUID.randomUUID();
        User target = user(targetId, RoleType.BUSINESS);
        target.setAdminLockedAt(Instant.now());
        when(userRepository.findById(targetId)).thenReturn(Optional.of(target));

        ResponseStatusException error = assertThrows(ResponseStatusException.class,
                () -> service.lockUser(targetId, new AdminAccountLockRequest("Lần 2", null), adminId));

        assertEquals(HttpStatus.CONFLICT, error.getStatusCode());
        verify(authService, never()).revokeAllSessions(any());
    }

    @Test
    void unlockClearsTheAdminLockAndNotifiesFleet() {
        UUID targetId = UUID.randomUUID();
        User target = user(targetId, RoleType.DRIVER);
        target.setStatus(UserStatus.LOCKED);
        target.setAdminLockedAt(Instant.now());
        target.setAdminLockReason("Gian lận");
        target.setAdminLockedBy(adminId);
        when(userRepository.findById(targetId)).thenReturn(Optional.of(target));
        when(userRepository.findById(adminId)).thenReturn(Optional.of(admin));
        when(sessionRepository.findByUser_Id(targetId)).thenReturn(List.of());

        AdminUserDetailResponse detail = service.unlockUser(targetId, new AdminAccountLockRequest("Đã xác minh", null), adminId);

        assertEquals(UserStatus.ACTIVE, target.getStatus());
        assertNull(target.getAdminLockedAt());
        assertNull(target.getAdminLockReason());
        assertNull(target.getAdminLockedBy());
        assertEquals("ACTIVE", detail.getAccount().getAccountStatus());
        ArgumentCaptor<AuditLog> audit = ArgumentCaptor.forClass(AuditLog.class);
        verify(auditLogRepository).save(audit.capture());
        assertEquals("ACCOUNT_UNLOCKED", audit.getValue().getAction());
        assertEquals("Đã xác minh", audit.getValue().getMetadata());
        ArgumentCaptor<UserAccountLockChangedEvent> event = ArgumentCaptor.forClass(UserAccountLockChangedEvent.class);
        verify(userEventPublisher).publishAccountLockChanged(event.capture());
        assertFalse(event.getValue().isLocked());
    }

    @Test
    void unlockAlsoClearsATemporaryPasswordLockoutWithoutNotifyingFleet() {
        UUID targetId = UUID.randomUUID();
        User target = user(targetId, RoleType.BUSINESS);
        target.setStatus(UserStatus.LOCKED);
        target.setLockedUntil(Instant.now().plus(10, ChronoUnit.MINUTES));
        target.setFailedLoginAttempts(5);
        when(userRepository.findById(targetId)).thenReturn(Optional.of(target));
        when(userRepository.findById(adminId)).thenReturn(Optional.of(admin));
        when(sessionRepository.findByUser_Id(targetId)).thenReturn(List.of());

        service.unlockUser(targetId, null, adminId);

        assertEquals(UserStatus.ACTIVE, target.getStatus());
        assertNull(target.getLockedUntil());
        assertEquals(0, target.getFailedLoginAttempts());
        verify(userEventPublisher, never()).publishAccountLockChanged(any());
    }

    @Test
    void unlockingAnActiveAccountIsAConflict() {
        UUID targetId = UUID.randomUUID();
        when(userRepository.findById(targetId)).thenReturn(Optional.of(user(targetId, RoleType.BUSINESS)));

        ResponseStatusException error = assertThrows(ResponseStatusException.class,
                () -> service.unlockUser(targetId, null, adminId));

        assertEquals(HttpStatus.CONFLICT, error.getStatusCode());
    }

    @Test
    void summaryDescribesBusinessAccountsAndTemporaryLockouts() {
        UUID businessId = UUID.randomUUID();
        User business = user(businessId, RoleType.BUSINESS);
        business.setStatus(UserStatus.LOCKED);
        Instant until = Instant.now().plus(5, ChronoUnit.MINUTES);
        business.setLockedUntil(until);
        business.setEnterpriseProfile(Enterprise.builder().id(UUID.randomUUID()).user(business)
                .companyLegalName("Công ty TNHH Vector").taxCode("0312345678")
                .verifyStatus(VerifyStatus.PENDING).build());

        AdminUserSummaryResponse summary = service.toSummary(business);

        assertEquals("BUSINESS", summary.getAccountType());
        assertEquals("Công ty TNHH Vector", summary.getCompanyLegalName());
        assertEquals("0312345678", summary.getTaxCode());
        assertEquals(VerifyStatus.PENDING, summary.getKycStatus());
        assertEquals("TEMP_LOCKED", summary.getAccountStatus());
        assertEquals(until, summary.getTemporarilyLockedUntil());
    }

    @Test
    void anExpiredPasswordLockoutCountsAsActive() {
        User user = user(UUID.randomUUID(), RoleType.DRIVER);
        user.setStatus(UserStatus.LOCKED);
        user.setLockedUntil(Instant.now().minus(1, ChronoUnit.MINUTES));

        assertEquals(AdminAccountStatus.ACTIVE, AdminUserServiceImpl.accountStatus(user, Instant.now()));
    }

    @Test
    void phoneSearchAcceptsSpacedAndInternationalForms() {
        assertEquals(List.of("84901234567", "0901234567"), AdminUserServiceImpl.phoneSearchForms("+84 901 234 567"));
        assertEquals(List.of("0901"), AdminUserServiceImpl.phoneSearchForms("0901"));
        assertEquals(List.of(), AdminUserServiceImpl.phoneSearchForms("Vector 01"));
        assertEquals(List.of(), AdminUserServiceImpl.phoneSearchForms("09"));
    }

    private static User user(UUID id, RoleType roleType) {
        return User.builder()
                .id(id)
                .email(id + "@vector.test")
                .phoneNumber("0900000000")
                .displayName("User " + id)
                .status(UserStatus.ACTIVE)
                .loginType(LoginType.LOCAL)
                .roles(new HashSet<>(Set.of(Role.builder().name(roleType).build())))
                .build();
    }
}
