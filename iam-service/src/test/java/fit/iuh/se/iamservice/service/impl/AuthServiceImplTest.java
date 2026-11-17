package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.UserResponse;
import fit.iuh.se.iamservice.dto.request.DriverRegisterRequest;
import fit.iuh.se.iamservice.dto.request.ForgotPasswordRequest;
import fit.iuh.se.iamservice.dto.request.FirebasePhoneTokenRequest;
import fit.iuh.se.iamservice.dto.request.RegisterPhoneCheckRequest;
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
import fit.iuh.se.iamservice.service.FirebasePhoneTokenVerifier;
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
    private FirebasePhoneTokenVerifier firebasePhoneTokenVerifier;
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
                userEventPublisherService,
                otpService,
                resendEmailService,
                firebasePhoneTokenVerifier,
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
                .isEmailVerified(true)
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
    }

    @Test
    void forgotPasswordDeletesTheCodeWhenDeliveryFails() {
        UUID userId = UUID.randomUUID();
        User user = User.builder()
                .id(userId)
                .email("driver@vector.local")
                .isEmailVerified(true)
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
                .isEmailVerified(true)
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
                .isEmailVerified(true)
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

    private FirebasePhoneTokenRequest firebaseToken(String token) {
        FirebasePhoneTokenRequest request = new FirebasePhoneTokenRequest();
        request.setFirebaseIdToken(token);
        return request;
    }

    @Test
    void forgotPasswordByPhoneDoesNotIssueAServerCode() {
        User user = unverifiedPhoneUser(UUID.randomUUID());
        user.setPasswordHash("encoded-password");
        user.setEmail("driver@vector.local");
        ForgotPasswordRequest request = new ForgotPasswordRequest();
        request.setUsername("0898000000");
        when(userRepository.findByUsername("0898000000")).thenReturn(Optional.of(user));

        AuthResponse response = authService.forgotPassword(request);

        assertEquals(200, response.getStatus());
        verify(otpService, never()).generatePasswordResetOtp(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.anyInt());
    }

    @Test
    void resetPasswordAcceptsAFirebaseTokenForTheAccountPhone() {
        UUID userId = UUID.randomUUID();
        User user = unverifiedPhoneUser(userId);
        user.setPasswordHash("old-password");
        ResetPasswordRequest request = new ResetPasswordRequest();
        request.setUsername("0898000000");
        request.setFirebaseIdToken("fb-token");
        request.setNewPassword("VectorDemo123!");
        when(userRepository.findByUsername("0898000000")).thenReturn(Optional.of(user));
        when(firebasePhoneTokenVerifier.verifyPhoneNumber("fb-token")).thenReturn("0898000000");
        when(passwordEncoder.encode("VectorDemo123!")).thenReturn("new-password-hash");
        when(sessionRepository.findByUser_Id(userId)).thenReturn(List.of());

        AuthResponse response = authService.resetPassword(request);

        assertEquals(200, response.getStatus());
        assertEquals("new-password-hash", user.getPasswordHash());
    }

    @Test
    void resetPasswordRejectsAFirebaseTokenForAnotherPhone() {
        User user = unverifiedPhoneUser(UUID.randomUUID());
        user.setPasswordHash("old-password");
        ResetPasswordRequest request = new ResetPasswordRequest();
        request.setUsername("0898000000");
        request.setFirebaseIdToken("fb-token");
        request.setNewPassword("VectorDemo123!");
        when(userRepository.findByUsername("0898000000")).thenReturn(Optional.of(user));
        when(firebasePhoneTokenVerifier.verifyPhoneNumber("fb-token")).thenReturn("0911111111");

        AuthResponse response = authService.resetPassword(request);

        assertEquals(400, response.getStatus());
        assertEquals("old-password", user.getPasswordHash());
    }

    @Test
    void confirmPhoneVerificationMarksThePhoneVerified() {
        UUID userId = UUID.randomUUID();
        User user = unverifiedPhoneUser(userId);
        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(firebasePhoneTokenVerifier.verifyPhoneNumber("fb-token")).thenReturn("0898000000");

        AuthResponse response = authService.confirmPhoneVerification(userId, firebaseToken("fb-token"));

        assertEquals(200, response.getStatus());
        assertTrue(user.isPhoneVerified());
        verify(userRepository).save(user);
    }

    @Test
    void confirmPhoneVerificationRejectsATokenForAnotherPhone() {
        UUID userId = UUID.randomUUID();
        User user = unverifiedPhoneUser(userId);
        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(firebasePhoneTokenVerifier.verifyPhoneNumber("fb-token")).thenReturn("0911111111");

        AuthResponse response = authService.confirmPhoneVerification(userId, firebaseToken("fb-token"));

        assertEquals(400, response.getStatus());
        assertFalse(user.isPhoneVerified());
        verify(userRepository, never()).save(user);
    }

    @Test
    void confirmPhoneVerificationRejectsAnInvalidToken() {
        UUID userId = UUID.randomUUID();
        User user = unverifiedPhoneUser(userId);
        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(firebasePhoneTokenVerifier.verifyPhoneNumber("bad"))
                .thenThrow(new FirebasePhoneTokenVerifier.InvalidPhoneTokenException("expired"));

        AuthResponse response = authService.confirmPhoneVerification(userId, firebaseToken("bad"));

        assertEquals(400, response.getStatus());
        assertFalse(user.isPhoneVerified());
    }

    @Test
    void confirmPhoneChangeUsesThePhoneFromTheToken() {
        UUID userId = UUID.randomUUID();
        User user = unverifiedPhoneUser(userId);
        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(firebasePhoneTokenVerifier.verifyPhoneNumber("fb-token")).thenReturn("0911111111");
        when(userRepository.findByPhoneNumber("0911111111")).thenReturn(Optional.empty());

        AuthResponse response = authService.confirmPhoneChange(userId, firebaseToken("fb-token"));

        assertEquals(200, response.getStatus());
        assertEquals("0911111111", user.getPhoneNumber());
        assertTrue(user.isPhoneVerified());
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
    void checkRegistrationPhoneRejectsAnAlreadyRegisteredPhone() {
        RegisterPhoneCheckRequest request = new RegisterPhoneCheckRequest();
        request.setPhoneNumber("+84898000000");
        when(userRepository.findByPhoneNumber("0898000000")).thenReturn(Optional.of(unverifiedPhoneUser(UUID.randomUUID())));

        AuthResponse response = authService.checkRegistrationPhone(request);

        assertEquals(400, response.getStatus());
    }

    @Test
    void verifyRegistrationPhoneIssuesAOneHourToken() {
        when(firebasePhoneTokenVerifier.verifyPhoneNumber("fb-token")).thenReturn("0898000000");
        when(userRepository.findByPhoneNumber("0898000000")).thenReturn(Optional.empty());

        AuthResponse response = authService.verifyRegistrationPhone(firebaseToken("fb-token"));

        assertEquals(200, response.getStatus());
        PhoneVerificationTokenResponse data = assertInstanceOf(PhoneVerificationTokenResponse.class, response.getData());
        assertNotNull(data.getPhoneVerificationToken());
        verify(otpService).savePhoneRegistrationToken(data.getPhoneVerificationToken(), "0898000000", 60);
    }

    @Test
    void verifyRegistrationPhoneRejectsAnInvalidToken() {
        when(firebasePhoneTokenVerifier.verifyPhoneNumber("bad"))
                .thenThrow(new FirebasePhoneTokenVerifier.InvalidPhoneTokenException("expired"));

        AuthResponse response = authService.verifyRegistrationPhone(firebaseToken("bad"));

        assertEquals(400, response.getStatus());
        verify(otpService, never()).savePhoneRegistrationToken(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyInt());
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


    // ---- Admin khoá tài khoản (/admin/users) ----

    private User adminLockedUser(UUID userId) {
        return User.builder()
                .id(userId)
                .email("locked@vector.local")
                .isEmailVerified(true)
                .passwordHash("hash")
                .loginType(LoginType.LOCAL)
                .status(UserStatus.LOCKED)
                .adminLockedAt(Instant.now())
                .adminLockReason("Gian lận COD.")
                .build();
    }

    @Test
    void loginToAnAdminLockedAccountIsRefusedWithTheReasonInVietnamese() {
        User user = adminLockedUser(UUID.randomUUID());
        when(userRepository.findByUsername("locked@vector.local")).thenReturn(Optional.of(user));
        when(passwordEncoder.matches("right", "hash")).thenReturn(true);
        fit.iuh.se.iamservice.dto.request.LoginRequest request = new fit.iuh.se.iamservice.dto.request.LoginRequest();
        request.setUsername("locked@vector.local");
        request.setPassword("right");

        AuthResponse response = authService.login(request);

        assertEquals(403, response.getStatus());
        assertEquals("Tài khoản của bạn đã bị quản trị viên khoá. Lý do: Gian lận COD. "
                + "Vui lòng liên hệ bộ phận hỗ trợ Vector để được giải quyết.", response.getMessage());
        assertEquals(UserStatus.LOCKED, user.getStatus());
        verify(sessionRepository, never()).save(org.mockito.ArgumentMatchers.any(Session.class));
    }

    @Test
    void wrongPasswordOnAnAdminLockedAccountDoesNotRevealTheLockNorUnlockIt() {
        User user = adminLockedUser(UUID.randomUUID());
        user.setLockedUntil(Instant.now().minusSeconds(60));
        when(userRepository.findByUsername("locked@vector.local")).thenReturn(Optional.of(user));
        when(passwordEncoder.matches("wrong", "hash")).thenReturn(false);
        fit.iuh.se.iamservice.dto.request.LoginRequest request = new fit.iuh.se.iamservice.dto.request.LoginRequest();
        request.setUsername("locked@vector.local");
        request.setPassword("wrong");

        AuthResponse response = authService.login(request);

        assertEquals(401, response.getStatus());
        assertEquals(UserStatus.LOCKED, user.getStatus());
        assertNotNull(user.getAdminLockedAt());
        assertEquals(0, user.getFailedLoginAttempts());
        verify(userRepository, never()).save(user);
    }

    @Test
    void refreshForAnAdminLockedAccountIsRefusedAndTheSessionDropped() {
        User user = adminLockedUser(UUID.randomUUID());
        Session session = Session.builder().id(UUID.randomUUID()).user(user)
                .refreshToken("refresh-1").expiresAt(Instant.now().plusSeconds(3600)).build();
        when(sessionRepository.findByRefreshToken("refresh-1")).thenReturn(Optional.of(session));
        fit.iuh.se.iamservice.dto.request.RefreshRequest request = new fit.iuh.se.iamservice.dto.request.RefreshRequest();
        request.setRefreshToken("refresh-1");

        AuthResponse response = authService.refresh(request);

        assertEquals(403, response.getStatus());
        verify(sessionRepository).delete(session);
        verify(tokenProvider, never()).generateTokenFromUser(org.mockito.ArgumentMatchers.any(User.class),
                org.mockito.ArgumentMatchers.any(UUID.class));
    }

    @Test
    void resetPasswordDoesNotLiftAnAdminLock() {
        UUID userId = UUID.randomUUID();
        User user = adminLockedUser(userId);
        ResetPasswordRequest request = new ResetPasswordRequest();
        request.setUsername("locked@vector.local");
        request.setOtp("123456");
        request.setNewPassword("VectorDemo123!");
        when(userRepository.findByUsername("locked@vector.local")).thenReturn(Optional.of(user));
        when(otpService.validatePasswordResetOtp(userId, "123456")).thenReturn(true);
        when(passwordEncoder.encode("VectorDemo123!")).thenReturn("new-hash");
        when(sessionRepository.findByUser_Id(userId)).thenReturn(List.of());

        authService.resetPassword(request);

        assertEquals(UserStatus.LOCKED, user.getStatus());
        assertNotNull(user.getAdminLockedAt());
    }

    private void sessionsSaveWithAnId() {
        when(sessionRepository.save(org.mockito.ArgumentMatchers.any(Session.class))).thenAnswer(invocation -> {
            Session saved = invocation.getArgument(0);
            saved.setId(UUID.randomUUID());
            return saved;
        });
    }

    private fit.iuh.se.iamservice.dto.request.EnterpriseRegisterRequest enterpriseRequest() {
        fit.iuh.se.iamservice.dto.request.EnterpriseRegisterRequest request = new fit.iuh.se.iamservice.dto.request.EnterpriseRegisterRequest();
        request.setPassword("VectorDemo123!");
        request.setPhoneNumber("0898111222");
        request.setPhoneVerificationToken("phone-token");
        request.setCompanyLegalName("Cong ty Vector");
        request.setTaxCode("0310000001");
        return request;
    }

    @Test
    void registerEnterpriseStoresAVerifiedPhoneAndNoEmail() {
        when(otpService.getPhoneFromRegistrationToken("phone-token")).thenReturn("0898111222");
        when(userRepository.findByPhoneNumber("0898111222")).thenReturn(Optional.empty());
        when(enterpriseRepository.findByTaxCode("0310000001")).thenReturn(Optional.empty());
        when(roleRepository.findByName(RoleType.BUSINESS))
                .thenReturn(Optional.of(Role.builder().name(RoleType.BUSINESS).build()));
        when(passwordEncoder.encode("VectorDemo123!")).thenReturn("hash");
        when(sessionRepository.findByUser_Id(org.mockito.ArgumentMatchers.any())).thenReturn(List.of());
        sessionsSaveWithAnId();
        org.mockito.ArgumentCaptor<User> saved = org.mockito.ArgumentCaptor.forClass(User.class);

        AuthResponse response = authService.registerEnterprise(enterpriseRequest());

        assertEquals(200, response.getStatus());
        verify(userRepository).save(saved.capture());
        assertEquals("0898111222", saved.getValue().getPhoneNumber());
        assertNull(saved.getValue().getEmail());
        assertTrue(saved.getValue().isPhoneVerified());
        verify(otpService).deletePhoneRegistrationToken("phone-token");
    }

    @Test
    void registerEnterpriseRejectsAPhoneThatWasNotVerified() {
        when(otpService.getPhoneFromRegistrationToken("phone-token")).thenReturn(null);

        AuthResponse response = authService.registerEnterprise(enterpriseRequest());

        assertEquals(400, response.getStatus());
        verify(userRepository, never()).save(org.mockito.ArgumentMatchers.any(User.class));
    }

    @Test
    void registerEnterpriseRejectsATokenIssuedForAnotherPhone() {
        when(otpService.getPhoneFromRegistrationToken("phone-token")).thenReturn("0898999999");

        AuthResponse response = authService.registerEnterprise(enterpriseRequest());

        assertEquals(400, response.getStatus());
        verify(userRepository, never()).save(org.mockito.ArgumentMatchers.any(User.class));
        verify(otpService, never()).deletePhoneRegistrationToken("phone-token");
    }

    private User userWithUnverifiedEmail() {
        return User.builder()
                .id(UUID.randomUUID())
                .email("someone@gmail.com")
                .phoneNumber("0898000000")
                .passwordHash("encoded-password")
                .loginType(LoginType.LOCAL)
                .build();
    }

    @Test
    void loginWithAnUnverifiedEmailIsRefusedLikeAnUnknownAccount() {
        when(userRepository.findByUsername("someone@gmail.com")).thenReturn(Optional.of(userWithUnverifiedEmail()));
        fit.iuh.se.iamservice.dto.request.LoginRequest request = new fit.iuh.se.iamservice.dto.request.LoginRequest();
        request.setUsername("someone@gmail.com");
        request.setPassword("right");

        AuthResponse response = authService.login(request);

        assertEquals(401, response.getStatus());
        verify(passwordEncoder, never()).matches(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void forgotPasswordNeverMailsAnUnverifiedEmail() {
        when(userRepository.findByUsername("someone@gmail.com")).thenReturn(Optional.of(userWithUnverifiedEmail()));
        ForgotPasswordRequest request = new ForgotPasswordRequest();
        request.setUsername("someone@gmail.com");

        AuthResponse response = authService.forgotPassword(request);

        assertEquals(200, response.getStatus());
        verify(otpService, never()).generatePasswordResetOtp(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.anyInt());
        verify(resendEmailService, never()).sendOtpEmail(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
    }

    private User holderWithEnterprise(VerifyStatus status) {
        UUID holderId = UUID.randomUUID();
        User holder = unverifiedPhoneUser(holderId);
        holder.setPhoneNumber("0898000000");
        holder.setPhoneVerified(true);
        when(enterpriseRepository.findByUserId(holderId))
                .thenReturn(Optional.of(Enterprise.builder().user(holder).verifyStatus(status).build()));
        return holder;
    }

    @Test
    void checkRegistrationPhoneAllowsAPhoneHeldByARejectedEnterprise() {
        RegisterPhoneCheckRequest request = new RegisterPhoneCheckRequest();
        request.setPhoneNumber("+84898000000");
        User holder = holderWithEnterprise(VerifyStatus.REJECTED);
        when(userRepository.findByPhoneNumber("0898000000")).thenReturn(Optional.of(holder));

        AuthResponse response = authService.checkRegistrationPhone(request);

        assertEquals(200, response.getStatus());
    }

    @Test
    void checkRegistrationPhoneStillRejectsAPhoneHeldByAPendingEnterprise() {
        RegisterPhoneCheckRequest request = new RegisterPhoneCheckRequest();
        request.setPhoneNumber("+84898000000");
        User holder = holderWithEnterprise(VerifyStatus.PENDING);
        when(userRepository.findByPhoneNumber("0898000000")).thenReturn(Optional.of(holder));

        AuthResponse response = authService.checkRegistrationPhone(request);

        assertEquals(400, response.getStatus());
    }

    @Test
    void confirmPhoneChangeTakesThePhoneFromARejectedEnterprise() {
        UUID userId = UUID.randomUUID();
        User user = unverifiedPhoneUser(userId);
        User holder = holderWithEnterprise(VerifyStatus.REJECTED);
        user.setPhoneNumber("0911111111");
        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(firebasePhoneTokenVerifier.verifyPhoneNumber("fb-token")).thenReturn("0898000000");
        when(userRepository.findByPhoneNumber("0898000000")).thenReturn(Optional.of(holder));
        when(sessionRepository.findByUser_Id(holder.getId())).thenReturn(List.of());

        AuthResponse response = authService.confirmPhoneChange(userId, firebaseToken("fb-token"));

        assertEquals(200, response.getStatus());
        assertNull(holder.getPhoneNumber());
        assertFalse(holder.isPhoneVerified());
        verify(userRepository).saveAndFlush(holder);
        assertEquals("0898000000", user.getPhoneNumber());
        assertTrue(user.isPhoneVerified());
    }

    private User businessLoginUser() {
        User user = User.builder()
                .id(UUID.randomUUID())
                .phoneNumber("0898333444")
                .passwordHash("hash")
                .loginType(LoginType.LOCAL)
                .roles(new HashSet<>(Set.of(Role.builder().name(RoleType.BUSINESS).build())))
                .build();
        when(userRepository.findByUsername("0898333444")).thenReturn(Optional.of(user));
        return user;
    }

    private fit.iuh.se.iamservice.dto.request.LoginRequest loginAs(String requiredRole) {
        fit.iuh.se.iamservice.dto.request.LoginRequest request = new fit.iuh.se.iamservice.dto.request.LoginRequest();
        request.setUsername("0898333444");
        request.setPassword("Password@123");
        request.setRequiredRole(requiredRole);
        return request;
    }

    @Test
    void businessAccountOnTheDriverAppIsRefusedWithoutTouchingItsSessions() {
        businessLoginUser();
        when(passwordEncoder.matches("Password@123", "hash")).thenReturn(true);

        AuthResponse response = authService.login(loginAs("DRIVER"));

        assertEquals(403, response.getStatus());
        assertEquals(java.util.Map.of("code", "WRONG_APP"), response.getData());
        assertTrue(response.getMessage().contains("doanh nghiệp"));
        verify(sessionRepository, never()).findByUser_Id(org.mockito.ArgumentMatchers.any());
        verify(sessionRepository, never()).save(org.mockito.ArgumentMatchers.any());
    }

    @Test
    void temporarilyLockedAccountGetsAVietnameseMessageWithTheWaitTime() {
        User user = businessLoginUser();
        user.setStatus(UserStatus.LOCKED);
        user.setLockedUntil(Instant.now().plusSeconds(600));

        AuthResponse response = authService.login(loginAs(null));

        assertEquals(403, response.getStatus());
        assertEquals(java.util.Map.of("code", "ACCOUNT_TEMP_LOCKED"), response.getData());
        assertTrue(response.getMessage().contains("10 phút") || response.getMessage().contains("11 phút"));
    }
}
