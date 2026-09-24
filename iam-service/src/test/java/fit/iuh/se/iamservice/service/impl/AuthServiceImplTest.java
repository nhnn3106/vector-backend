package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.UserResponse;
import fit.iuh.se.iamservice.dto.request.ConfirmPhoneVerificationRequest;
import fit.iuh.se.iamservice.dto.request.DriverRegisterRequest;
import fit.iuh.se.iamservice.dto.request.ForgotPasswordRequest;
import fit.iuh.se.iamservice.dto.request.RegisterPhoneOtpRequest;
import fit.iuh.se.iamservice.dto.request.VerifyRegisterPhoneOtpRequest;
import fit.iuh.se.iamservice.dto.response.PhoneVerificationTokenResponse;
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
import fit.iuh.se.iamservice.service.SmsOtpSender;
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
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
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
    private SmsOtpSender smsOtpSender;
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
                smsOtpSender,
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
        verify(smsOtpSender, never()).sendOtp(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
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

    private User unverifiedPhoneUser(UUID userId) {
        return User.builder()
                .id(userId)
                .phoneNumber("0898000000")
                .loginType(LoginType.LOCAL)
                .build();
    }

    private ConfirmPhoneVerificationRequest phoneOtp(String otp) {
        ConfirmPhoneVerificationRequest request = new ConfirmPhoneVerificationRequest();
        request.setOtp(otp);
        return request;
    }

    @Test
    void requestPhoneVerificationSendsACodeToTheCurrentPhone() {
        UUID userId = UUID.randomUUID();
        String target = "PHONE_VERIFY_" + userId + "_0898000000";
        when(userRepository.findById(userId)).thenReturn(Optional.of(unverifiedPhoneUser(userId)));
        when(otpService.tryStartResendCooldown(target, 60)).thenReturn(true);
        when(otpService.generateOtp(target, 10)).thenReturn("654321");

        AuthResponse response = authService.requestPhoneVerification(userId);

        assertEquals(200, response.getStatus());
        verify(smsOtpSender).sendOtp("0898000000", "654321");
    }

    @Test
    void requestPhoneVerificationIsRejectedDuringTheResendCooldown() {
        UUID userId = UUID.randomUUID();
        when(userRepository.findById(userId)).thenReturn(Optional.of(unverifiedPhoneUser(userId)));
        when(otpService.tryStartResendCooldown("PHONE_VERIFY_" + userId + "_0898000000", 60)).thenReturn(false);

        AuthResponse response = authService.requestPhoneVerification(userId);

        assertEquals(429, response.getStatus());
        verify(smsOtpSender, never()).sendOtp(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void requestPhoneVerificationIsRejectedWhenAlreadyVerified() {
        UUID userId = UUID.randomUUID();
        User user = unverifiedPhoneUser(userId);
        user.setPhoneVerified(true);
        when(userRepository.findById(userId)).thenReturn(Optional.of(user));

        AuthResponse response = authService.requestPhoneVerification(userId);

        assertEquals(400, response.getStatus());
        verify(smsOtpSender, never()).sendOtp(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void requestPhoneVerificationCleansUpWhenDeliveryFails() {
        UUID userId = UUID.randomUUID();
        String target = "PHONE_VERIFY_" + userId + "_0898000000";
        when(userRepository.findById(userId)).thenReturn(Optional.of(unverifiedPhoneUser(userId)));
        when(otpService.tryStartResendCooldown(target, 60)).thenReturn(true);
        when(otpService.generateOtp(target, 10)).thenReturn("654321");
        doThrow(new IllegalStateException("provider down")).when(smsOtpSender).sendOtp("0898000000", "654321");

        AuthResponse response = authService.requestPhoneVerification(userId);

        assertEquals(502, response.getStatus());
        verify(otpService).deleteOtp(target);
        verify(otpService).clearResendCooldown(target);
    }

    @Test
    void confirmPhoneVerificationMarksThePhoneVerified() {
        UUID userId = UUID.randomUUID();
        User user = unverifiedPhoneUser(userId);
        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(otpService.validateOtpWithAttemptLimit("PHONE_VERIFY_" + userId + "_0898000000", "654321", 5)).thenReturn(true);

        AuthResponse response = authService.confirmPhoneVerification(userId, phoneOtp("654321"));

        assertEquals(200, response.getStatus());
        assertTrue(user.isPhoneVerified());
        verify(userRepository).save(user);
    }

    @Test
    void confirmPhoneVerificationRejectsAWrongCode() {
        UUID userId = UUID.randomUUID();
        User user = unverifiedPhoneUser(userId);
        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(otpService.validateOtpWithAttemptLimit("PHONE_VERIFY_" + userId + "_0898000000", "000000", 5)).thenReturn(false);

        AuthResponse response = authService.confirmPhoneVerification(userId, phoneOtp("000000"));

        assertEquals(400, response.getStatus());
        assertFalse(user.isPhoneVerified());
        verify(userRepository, never()).save(user);
    }

    private DriverRegisterRequest driverRegistration(String token) {
        DriverRegisterRequest request = new DriverRegisterRequest();
        request.setFullName("Nguyen Van A");
        request.setPhoneNumber("0898000000");
        request.setPassword("Password@123");
        request.setNationalId("079123456789");
        request.setLicenseNumber("790123456789");
        request.setLicenseClass("C");
        request.setPhoneVerificationToken(token);
        return request;
    }

    @Test
    void requestRegistrationPhoneOtpRejectsAnAlreadyRegisteredPhone() {
        RegisterPhoneOtpRequest request = new RegisterPhoneOtpRequest();
        request.setPhoneNumber("0898000000");
        when(userRepository.findByPhoneNumber("0898000000")).thenReturn(Optional.of(unverifiedPhoneUser(UUID.randomUUID())));

        AuthResponse response = authService.requestRegistrationPhoneOtp(request);

        assertEquals(400, response.getStatus());
        verify(smsOtpSender, never()).sendOtp(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void requestRegistrationPhoneOtpStopsAtTheDailyQuota() {
        RegisterPhoneOtpRequest request = new RegisterPhoneOtpRequest();
        request.setPhoneNumber("0898000000");
        when(userRepository.findByPhoneNumber("0898000000")).thenReturn(Optional.empty());
        when(otpService.tryStartResendCooldown("REGISTER_PHONE_0898000000", 60)).thenReturn(true);
        when(otpService.tryConsumeDailySendQuota("REGISTER_PHONE_0898000000", 5)).thenReturn(false);

        AuthResponse response = authService.requestRegistrationPhoneOtp(request);

        assertEquals(429, response.getStatus());
        verify(smsOtpSender, never()).sendOtp(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void requestRegistrationPhoneOtpSendsTheCode() {
        RegisterPhoneOtpRequest request = new RegisterPhoneOtpRequest();
        request.setPhoneNumber("0898000000");
        when(userRepository.findByPhoneNumber("0898000000")).thenReturn(Optional.empty());
        when(otpService.tryStartResendCooldown("REGISTER_PHONE_0898000000", 60)).thenReturn(true);
        when(otpService.tryConsumeDailySendQuota("REGISTER_PHONE_0898000000", 5)).thenReturn(true);
        when(otpService.generateOtp("REGISTER_PHONE_0898000000", 10)).thenReturn("112233");

        AuthResponse response = authService.requestRegistrationPhoneOtp(request);

        assertEquals(200, response.getStatus());
        verify(smsOtpSender).sendOtp("0898000000", "112233");
    }

    @Test
    void verifyRegistrationPhoneOtpIssuesAOneHourToken() {
        VerifyRegisterPhoneOtpRequest request = new VerifyRegisterPhoneOtpRequest();
        request.setPhoneNumber("0898000000");
        request.setOtp("112233");
        when(otpService.validateOtpWithAttemptLimit("REGISTER_PHONE_0898000000", "112233", 5)).thenReturn(true);

        AuthResponse response = authService.verifyRegistrationPhoneOtp(request);

        assertEquals(200, response.getStatus());
        PhoneVerificationTokenResponse data = assertInstanceOf(PhoneVerificationTokenResponse.class, response.getData());
        assertNotNull(data.getPhoneVerificationToken());
        verify(otpService).savePhoneRegistrationToken(data.getPhoneVerificationToken(), "0898000000", 60);
    }

    @Test
    void registerDriverRejectsATokenIssuedForAnotherPhone() {
        when(otpService.getPhoneFromRegistrationToken("token-1")).thenReturn("0911111111");

        AuthResponse response = authService.registerDriver(driverRegistration("token-1"));

        assertEquals(400, response.getStatus());
        verify(userRepository, never()).save(org.mockito.ArgumentMatchers.any(User.class));
    }

    @Test
    void registerDriverMarksThePhoneVerifiedAndConsumesTheToken() {
        when(otpService.getPhoneFromRegistrationToken("token-1")).thenReturn("0898000000");
        when(userRepository.findByPhoneNumber("0898000000")).thenReturn(Optional.empty());
        when(roleRepository.findByName(RoleType.DRIVER)).thenReturn(Optional.of(Role.builder().name(RoleType.DRIVER).build()));
        when(passwordEncoder.encode("Password@123")).thenReturn("hashed");
        org.mockito.ArgumentCaptor<User> savedUser = org.mockito.ArgumentCaptor.forClass(User.class);
        when(userRepository.save(savedUser.capture())).thenAnswer(invocation -> invocation.getArgument(0));
        when(driverRepository.save(org.mockito.ArgumentMatchers.any(Driver.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(sessionRepository.save(org.mockito.ArgumentMatchers.any(Session.class))).thenAnswer(invocation -> {
            Session session = invocation.getArgument(0);
            session.setId(UUID.randomUUID());
            return session;
        });

        AuthResponse response = authService.registerDriver(driverRegistration("token-1"));

        assertEquals(200, response.getStatus());

        assertTrue(savedUser.getValue().isPhoneVerified());
        verify(otpService).deletePhoneRegistrationToken("token-1");
    }

}
