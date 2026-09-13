package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.UserResponse;
import fit.iuh.se.iamservice.dto.request.ForgotPasswordRequest;
import fit.iuh.se.iamservice.dto.request.ResetPasswordRequest;
import fit.iuh.se.iamservice.enums.DriverStatus;
import fit.iuh.se.iamservice.enums.LoginType;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.model.Role;
import fit.iuh.se.iamservice.model.Session;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.publisher.EnterpriseMessagePublisher;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.EnterpriseRepository;
import fit.iuh.se.iamservice.repository.RoleRepository;
import fit.iuh.se.iamservice.repository.SessionRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.security.JwtTokenProvider;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import fit.iuh.se.iamservice.service.OtpService;
import fit.iuh.se.iamservice.service.ResendEmailService;
import fit.iuh.se.iamservice.service.ZaloZnsService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class AuthServiceImplTest {

    @Mock
    private UserRepository userRepository;
    @Mock
    private SessionRepository sessionRepository;
    @Mock
    private JwtTokenProvider tokenProvider;
    @Mock
    private PasswordEncoder passwordEncoder;
    @Mock
    private RoleRepository roleRepository;
    @Mock
    private DriverRepository driverRepository;
    @Mock
    private EnterpriseRepository enterpriseRepository;
    @Mock
    private EnterpriseMessagePublisher enterpriseMessagePublisher;
    @Mock
    private UserEventPublisherService userEventPublisherService;
    @Mock
    private OtpService otpService;
    @Mock
    private ResendEmailService resendEmailService;
    @Mock
    private ZaloZnsService zaloZnsService;
    @Mock
    private StringRedisTemplate redisTemplate;
    @Mock
    private ValueOperations<String, String> valueOperations;

    private AuthServiceImpl authService;

    @BeforeEach
    void setUp() {
        authService = new AuthServiceImpl(
                userRepository,
                sessionRepository,
                tokenProvider,
                passwordEncoder,
                roleRepository,
                driverRepository,
                enterpriseRepository,
                enterpriseMessagePublisher,
                "test-google-client-id",
                userEventPublisherService,
                otpService,
                resendEmailService,
                zaloZnsService,
                redisTemplate,
                1_800_000L
        );
    }

    @Test
    void getMeReturnsSpecializedProfilesAsChildrenOfUser() {
        UUID userId = UUID.randomUUID();
        UUID driverId = UUID.randomUUID();
        UUID enterpriseId = UUID.randomUUID();
        User user = User.builder()
                .id(userId)
                .phoneNumber("0898000000")
                .email("profile@vector.local")
                .displayName("Vector profile")
                .status(UserStatus.ACTIVE)
                .loginType(LoginType.LOCAL)
                .roles(new HashSet<>(Set.of(Role.builder().name(RoleType.DRIVER).build())))
                .build();
        Driver driver = Driver.builder()
                .id(driverId)
                .user(user)
                .fullName("Vector Driver")
                .verifyStatus(VerifyStatus.APPROVED)
                .driverStatus(DriverStatus.ACTIVE)
                .build();
        Enterprise enterprise = Enterprise.builder()
                .id(enterpriseId)
                .user(user)
                .companyLegalName("Vector Logistics")
                .taxCode("0310000000")
                .verifyStatus(VerifyStatus.PENDING)
                .build();

        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(driverRepository.findByUserId(userId)).thenReturn(Optional.of(driver));
        when(enterpriseRepository.findByUserId(userId)).thenReturn(Optional.of(enterprise));

        AuthResponse response = authService.getMe(userId);
        UserResponse currentUser = assertInstanceOf(UserResponse.class, response.getData());

        assertEquals(200, response.getStatus());
        assertNotNull(currentUser.getDriverProfile());
        assertEquals(driverId, currentUser.getDriverProfile().getId());
        assertEquals(DriverStatus.ACTIVE, currentUser.getDriverStatus());
        assertNotNull(currentUser.getEnterpriseProfile());
        assertEquals(enterpriseId, currentUser.getEnterpriseProfile().getId());
    }
    @Test
    void forgotPasswordSendsAnOtpToTheMatchingEmail() {
        UUID userId = UUID.randomUUID();
        User user = User.builder()
                .id(userId)
                .email("driver@vector.local")
                .phoneNumber("0898000000")
                .passwordHash("encoded-password")
                .loginType(LoginType.LOCAL)
                .build();
        ForgotPasswordRequest request = new ForgotPasswordRequest();
        request.setUsername("driver@vector.local");

        when(userRepository.findByUsername("driver@vector.local")).thenReturn(Optional.of(user));
        when(otpService.generatePasswordResetOtp(userId, 10)).thenReturn("123456");

        AuthResponse response = authService.forgotPassword(request);

        assertEquals(200, response.getStatus());
        verify(resendEmailService).sendOtpEmail("driver@vector.local", "123456");
    }

    @Test
    void forgotPasswordReturnsTheSameResponseForAnUnknownAccount() {
        ForgotPasswordRequest request = new ForgotPasswordRequest();
        request.setUsername("missing@vector.local");

        when(userRepository.findByUsername("missing@vector.local")).thenReturn(Optional.empty());

        AuthResponse response = authService.forgotPassword(request);

        assertEquals(200, response.getStatus());
        verify(otpService, never()).generatePasswordResetOtp(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.anyInt());
        verify(resendEmailService, never()).sendOtpEmail(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
        verify(zaloZnsService, never()).sendOtpSms(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void forgotPasswordDeletesTheCodeWhenDeliveryFails() {
        UUID userId = UUID.randomUUID();
        User user = User.builder()
                .id(userId)
                .email("driver@vector.local")
                .passwordHash("encoded-password")
                .loginType(LoginType.LOCAL)
                .build();
        ForgotPasswordRequest request = new ForgotPasswordRequest();
        request.setUsername("driver@vector.local");

        when(userRepository.findByUsername("driver@vector.local")).thenReturn(Optional.of(user));
        when(otpService.generatePasswordResetOtp(userId, 10)).thenReturn("123456");
        doThrow(new IllegalStateException("delivery unavailable"))
                .when(resendEmailService).sendOtpEmail("driver@vector.local", "123456");

        AuthResponse response = authService.forgotPassword(request);

        assertEquals(200, response.getStatus());
        verify(otpService).deletePasswordResetOtp(userId);
    }

    @Test
    void resetPasswordUpdatesCredentialsUnlocksTheUserAndRevokesSessions() {
        UUID userId = UUID.randomUUID();
        User user = User.builder()
                .id(userId)
                .email("driver@vector.local")
                .passwordHash("old-password")
                .loginType(LoginType.LOCAL)
                .status(UserStatus.LOCKED)
                .failedLoginAttempts(5)
                .lockedUntil(Instant.now().plusSeconds(300))
                .build();
        ResetPasswordRequest request = new ResetPasswordRequest();
        request.setUsername("driver@vector.local");
        request.setOtp("123456");
        request.setNewPassword("VectorDemo123!");

        Session existingSession = Session.builder().id(UUID.randomUUID()).user(user).build();
        when(userRepository.findByUsername("driver@vector.local")).thenReturn(Optional.of(user));
        when(otpService.validatePasswordResetOtp(userId, "123456")).thenReturn(true);
        when(passwordEncoder.encode("VectorDemo123!")).thenReturn("new-password-hash");
        when(sessionRepository.findByUser_Id(userId)).thenReturn(List.of(existingSession));
        when(redisTemplate.opsForValue()).thenReturn(valueOperations);

        AuthResponse response = authService.resetPassword(request);

        assertEquals(200, response.getStatus());
        assertEquals("new-password-hash", user.getPasswordHash());
        assertEquals(UserStatus.ACTIVE, user.getStatus());
        assertEquals(0, user.getFailedLoginAttempts());
        assertNull(user.getLockedUntil());
        verify(userRepository).save(user);
        verify(sessionRepository).deleteByUser_Id(userId);
        verify(redisTemplate).convertAndSend("session:revoked", existingSession.getId().toString());
    }

    @Test
    void resetPasswordDoesNotChangeCredentialsForAnInvalidCode() {
        UUID userId = UUID.randomUUID();
        User user = User.builder()
                .id(userId)
                .email("driver@vector.local")
                .passwordHash("old-password")
                .loginType(LoginType.LOCAL)
                .build();
        ResetPasswordRequest request = new ResetPasswordRequest();
        request.setUsername("driver@vector.local");
        request.setOtp("000000");
        request.setNewPassword("VectorDemo123!");

        when(userRepository.findByUsername("driver@vector.local")).thenReturn(Optional.of(user));
        when(otpService.validatePasswordResetOtp(userId, "000000")).thenReturn(false);

        AuthResponse response = authService.resetPassword(request);

        assertEquals(400, response.getStatus());
        assertEquals("old-password", user.getPasswordHash());
        verify(passwordEncoder, never()).encode(org.mockito.ArgumentMatchers.anyString());
        verify(userRepository, never()).save(user);
        verify(sessionRepository, never()).deleteByUser_Id(userId);
    }

}
