package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.request.*;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.DriverProfileResponse;
import fit.iuh.se.iamservice.dto.response.EnterpriseProfileResponse;
import fit.iuh.se.iamservice.dto.response.PhoneVerificationTokenResponse;
import fit.iuh.se.iamservice.dto.response.TokenResponse;
import fit.iuh.se.iamservice.dto.response.UserResponse;
import fit.iuh.se.iamservice.model.Session;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.enums.LoginType;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.enums.DriverStatus;
import fit.iuh.se.iamservice.repository.SessionRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.repository.RoleRepository;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.model.Role;
import fit.iuh.se.iamservice.security.JwtTokenProvider;
import fit.iuh.se.iamservice.service.AuthService;
import fit.iuh.se.iamservice.service.OtpService;
import fit.iuh.se.iamservice.service.ResendEmailService;
import fit.iuh.se.iamservice.service.FirebasePhoneTokenVerifier;
import fit.iuh.se.iamservice.dto.event.BusinessUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverUserCreatedEvent;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.repository.EnterpriseRepository;
import fit.iuh.se.iamservice.publisher.EnterpriseMessagePublisher;
import fit.iuh.se.iamservice.dto.message.EnterpriseCreatedMessage;
import fit.iuh.se.iamservice.model.VerifyStatus;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

@Slf4j
@Service
public class AuthServiceImpl implements AuthService {

    private static final String PENDING_DRIVER_DOCUMENT_URL = "https://example.invalid/pending-driver-document";

    /** Xem revokeAllSessions(): key thu hoi 1 session cu the, TTL = doi token con song bao lau. */
    private static final String REVOKED_SESSION_PREFIX = "revoked:sid:";
    /** Cac gateway (api-gateway, location-service, dispatcher-service) subscribe kenh nay
     *  de ngat ngay lap tuc bat ky socket nao dang mo cua session vua bi thu hoi. */
    private static final String SESSION_REVOKED_CHANNEL = "session:revoked";

    private final UserRepository userRepository;
    private final SessionRepository sessionRepository;
    private final JwtTokenProvider tokenProvider;
    private final PasswordEncoder passwordEncoder;
    private final RoleRepository roleRepository;
    private final DriverRepository driverRepository;
    private final EnterpriseRepository enterpriseRepository;
    private final EnterpriseMessagePublisher enterpriseMessagePublisher;
    private final UserEventPublisherService userEventPublisherService;
    private final OtpService otpService;
    private final ResendEmailService resendEmailService;
    private final FirebasePhoneTokenVerifier firebasePhoneTokenVerifier;
    private final StringRedisTemplate redisTemplate;
    private final long refreshExpirationMs;

    private static final int PASSWORD_RESET_OTP_EXPIRY_MINUTES = 10;
    private static final int ACCOUNT_CHANGE_OTP_EXPIRY_MINUTES = 10;
    /** Thoi gian nguoi dung co de hoan tat cac buoc con lai sau khi da xac minh SDT. */
    private static final int REGISTER_PHONE_TOKEN_EXPIRY_MINUTES = 60;

    public AuthServiceImpl(UserRepository userRepository, SessionRepository sessionRepository,
                           JwtTokenProvider tokenProvider, PasswordEncoder passwordEncoder,
                           RoleRepository roleRepository, DriverRepository driverRepository,
                           EnterpriseRepository enterpriseRepository,
                           EnterpriseMessagePublisher enterpriseMessagePublisher,
                           UserEventPublisherService userEventPublisherService,
                           OtpService otpService,
                           ResendEmailService resendEmailService,
                           FirebasePhoneTokenVerifier firebasePhoneTokenVerifier,
                           StringRedisTemplate redisTemplate,
                           @org.springframework.beans.factory.annotation.Value("${app.jwt.refresh-expiration-ms}") long refreshExpirationMs) {
        this.userRepository = userRepository;
        this.sessionRepository = sessionRepository;
        this.tokenProvider = tokenProvider;
        this.passwordEncoder = passwordEncoder;
        this.roleRepository = roleRepository;
        this.driverRepository = driverRepository;
        this.enterpriseRepository = enterpriseRepository;
        this.enterpriseMessagePublisher = enterpriseMessagePublisher;
        this.userEventPublisherService = userEventPublisherService;
        this.otpService = otpService;
        this.resendEmailService = resendEmailService;
        this.firebasePhoneTokenVerifier = firebasePhoneTokenVerifier;
        this.redisTemplate = redisTemplate;
        this.refreshExpirationMs = refreshExpirationMs;
    }

    /*
     * SĐT/email đang nằm ở một tài khoản bị TỪ CHỐI KYC (chưa từng được duyệt, không
     * phải admin) thì không còn "giữ" nữa: tài khoản đó không dùng được ứng dụng, còn
     * người đang xin số/email đã chứng minh sở hữu bằng OTP. Họ được lấy lại; tài khoản
     * bị từ chối chỉ bị gỡ SĐT/email đó (không xoá dữ liệu để không mồ côi bản ghi ở
     * payment/order/fleet). Tài khoản đang chờ duyệt hoặc đã duyệt vẫn giữ như cũ.
     */

    /** SĐT đã thuộc tài khoản khác và không nhường được. */
    private boolean isPhoneTaken(String phone) {
        if (phone == null || phone.isBlank()) return false;
        return userRepository.findByPhoneNumber(phone).filter(holder -> !isReleasableHolder(holder)).isPresent();
    }

    /** Email đã thuộc tài khoản khác và không nhường được. */
    private boolean isEmailTaken(String email) {
        if (email == null || email.isBlank()) return false;
        return userRepository.findByEmail(email).filter(holder -> !isReleasableHolder(holder)).isPresent();
    }

    private boolean isReleasableHolder(User holder) {
        boolean isAdmin = holder.getRoles().stream().anyMatch(role -> role.getName() == RoleType.SUPER_ADMIN);
        if (isAdmin) return false;
        VerifyStatus enterpriseStatus = enterpriseRepository.findByUserId(holder.getId())
                .map(Enterprise::getVerifyStatus).orElse(null);
        VerifyStatus driverStatus = driverRepository.findByUserId(holder.getId())
                .map(Driver::getVerifyStatus).orElse(null);
        boolean rejected = enterpriseStatus == VerifyStatus.REJECTED || driverStatus == VerifyStatus.REJECTED;
        boolean everApproved = enterpriseStatus == VerifyStatus.APPROVED || driverStatus == VerifyStatus.APPROVED;
        return rejected && !everApproved;
    }

    /** Gỡ SĐT khỏi tài khoản bị từ chối đang giữ nó, trước khi gán cho người đã xác minh. */
    private void releasePhoneFromRejectedHolder(String phone) {
        if (phone == null || phone.isBlank()) return;
        userRepository.findByPhoneNumber(phone).filter(this::isReleasableHolder).ifPresent(holder -> {
            holder.setPhoneNumber(null);
            holder.setPhoneVerified(false);
            userRepository.saveAndFlush(holder);
            revokeAllSessions(holder.getId());
            log.info("Released phone from rejected account {} to a newly verified owner", holder.getId());
        });
    }

    /** Gỡ email khỏi tài khoản bị từ chối đang giữ nó, trước khi gán cho người đã xác minh. */
    private void releaseEmailFromRejectedHolder(String email) {
        if (email == null || email.isBlank()) return;
        userRepository.findByEmail(email).filter(this::isReleasableHolder).ifPresent(holder -> {
            holder.setEmail(null);
            holder.setEmailVerified(false);
            userRepository.saveAndFlush(holder);
            revokeAllSessions(holder.getId());
            log.info("Released email from rejected account {} to a newly verified owner", holder.getId());
        });
    }

    /**
     * Thu hoi tat ca session hien co cua user: xoa khoi DB (refresh token chet
     * ngay) + danh dau "revoked" trong Redis kem TTL bang doi song access token
     * (de gateway/socket tu choi ngay ca khi access token cu chua het han theo
     * JWT) + bao qua pub/sub de gateway dang giu socket mo cua session do ngat
     * ket noi tuc thi thay vi cho request REST tiep theo moi phat hien ra.
     */
    @Override
    public void revokeAllSessions(java.util.UUID userId) {
        java.util.List<Session> existingSessions = sessionRepository.findByUser_Id(userId);
        if (existingSessions.isEmpty()) {
            return;
        }
        for (Session existing : existingSessions) {
            redisTemplate.opsForValue().set(
                    REVOKED_SESSION_PREFIX + existing.getId(),
                    "1",
                    tokenProvider.getJwtExpirationMs(),
                    java.util.concurrent.TimeUnit.MILLISECONDS
            );
            redisTemplate.convertAndSend(SESSION_REVOKED_CHANNEL, existing.getId().toString());
        }
        sessionRepository.deleteByUser_Id(userId);
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse login(LoginRequest request) {
        log.info("Attempting login for username: {}", request.getUsername());
        Optional<User> userOpt = findByLoginIdentifier(request.getUsername());
        if (userOpt.isEmpty()) {
            log.warn("Login failed: Username {} not found", request.getUsername());
            return AuthResponse.builder().status(401).message("Invalid credentials").build();
        }

        User user = userOpt.get();
        if (user.releaseExpiredAdminLock()) {
            log.info("Admin lock of user {} expired, unlocking", user.getId());
            userRepository.save(user);
        }
        // Admin khoá (khác khoá tạm 15' do sai mật khẩu): phải chặn trước nhánh
        // LOCKED bên dưới - nhánh đó tự mở khoá khi lockedUntil trống/đã qua. Chỉ
        // báo lý do khi mật khẩu đúng, và không tính vào số lần sai mật khẩu.
        if (user.isAdminLockActive()) {
            if (user.getPasswordHash() == null || !passwordEncoder.matches(request.getPassword(), user.getPasswordHash())) {
                log.warn("Login failed: admin-locked user {} supplied wrong credentials", user.getId());
                return AuthResponse.builder().status(401).message("Invalid credentials").build();
            }
            log.warn("Login refused: user {} is locked by an administrator", user.getId());
            return adminLockedResponse(user);
        }
        if (user.getStatus() == UserStatus.LOCKED) {
            if (user.getLockedUntil() != null && Instant.now().isBefore(user.getLockedUntil())) {
                log.warn("Login failed: User {} account is currently locked until {}", user.getId(), user.getLockedUntil());
                long minutes = Math.max(1, ChronoUnit.MINUTES.between(Instant.now(), user.getLockedUntil()) + 1);
                return AuthResponse.builder().status(403)
                        .message("Tài khoản tạm khoá do nhập sai mật khẩu 5 lần. Vui lòng thử lại sau "
                                + minutes + " phút hoặc dùng \"Quên mật khẩu\".")
                        .data(java.util.Map.of("code", "ACCOUNT_TEMP_LOCKED"))
                        .build();
            } else {
                log.info("User {} account lock duration expired, unlocking", user.getId());
                user.setStatus(UserStatus.ACTIVE);
                user.setFailedLoginAttempts(0);
                user.setLockedUntil(null);
            }
        }

        if (!passwordEncoder.matches(request.getPassword(), user.getPasswordHash())) {
            int attempts = user.getFailedLoginAttempts() + 1;
            user.setFailedLoginAttempts(attempts);
            if (attempts >= 5) {
                log.warn("User {} has been locked out due to 5 consecutive failed login attempts", user.getId());
                user.setStatus(UserStatus.LOCKED);
                user.setLockedUntil(Instant.now().plus(15, ChronoUnit.MINUTES));
            } else {
                log.warn("Login failed for user {}: Incorrect password (Attempt {}/5)", user.getId(), attempts);
            }
            userRepository.save(user);
            return AuthResponse.builder().status(401).message("Invalid credentials").build();
        }

        user.setFailedLoginAttempts(0);
        userRepository.save(user);

        AuthResponse wrongApp = wrongAppResponse(user, request.getRequiredRole());
        if (wrongApp != null) {
            log.warn("Login refused: user {} lacks role {} required by the client app", user.getId(), request.getRequiredRole());
            return wrongApp;
        }

        log.info("User {} successfully logged in", user.getId());
        return createTokensForUser(user);
    }


    @Override
    public AuthResponse forgotPassword(ForgotPasswordRequest request) {
        String username = request.getUsername().trim();
        Optional<User> userOpt = findByLoginIdentifier(username);

        if (userOpt.isPresent()) {
            User user = userOpt.get();
            boolean usernameIsPhone = user.getPhoneNumber() != null && user.getPhoneNumber().equals(username);
            if (user.getLoginType() == LoginType.LOCAL && user.getPasswordHash() != null && !usernameIsPhone) {
                try {
                    String otp = otpService.generatePasswordResetOtp(user.getId(), PASSWORD_RESET_OTP_EXPIRY_MINUTES);
                    sendPasswordResetOtp(user, otp);
                    log.info("Password reset code issued for user {}", user.getId());
                } catch (RuntimeException exception) {
                    try {
                        otpService.deletePasswordResetOtp(user.getId());
                    } catch (RuntimeException cleanupException) {
                        log.error("Unable to remove undelivered password reset code for user {}", user.getId(), cleanupException);
                    }
                    log.error("Unable to deliver password reset code for user {}", user.getId(), exception);
                }
            }
        }

        return AuthResponse.builder()
                .status(200)
                .message("If an account matches the supplied contact, a verification code has been sent")
                .build();
    }


    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse resetPassword(ResetPasswordRequest request) {
        Optional<User> userOpt = findByLoginIdentifier(request.getUsername().trim());
        if (userOpt.isEmpty() || userOpt.get().getLoginType() != LoginType.LOCAL || userOpt.get().getPasswordHash() == null) {
            return AuthResponse.builder().status(400).message("Invalid or expired verification code").build();
        }

        User user = userOpt.get();
        if (!isPasswordResetProofValid(user, request)) {
            return AuthResponse.builder().status(400).message("Invalid or expired verification code").build();
        }

        user.setPasswordHash(passwordEncoder.encode(request.getNewPassword()));
        user.setFailedLoginAttempts(0);
        user.setLockedUntil(null);
        // Đặt lại mật khẩu chỉ gỡ khoá tạm do sai mật khẩu, không gỡ khoá của admin.
        if (!user.isAdminLockActive()) {
            user.setStatus(UserStatus.ACTIVE);
        }
        userRepository.save(user);
        revokeAllSessions(user.getId());

        log.info("Password reset successfully for user {}", user.getId());
        return AuthResponse.builder().status(200).message("Password reset successfully").build();
    }

    /** SDT: Firebase ID token phai chung minh dung SDT cua tai khoan. Email: ma OTP da gui qua email. */
    private boolean isPasswordResetProofValid(User user, ResetPasswordRequest request) {
        if (request.getFirebaseIdToken() != null && !request.getFirebaseIdToken().isBlank()) {
            String verifiedPhone = verifiedPhoneOrNull(request.getFirebaseIdToken());
            return verifiedPhone != null
                    && verifiedPhone.equals(FirebasePhoneTokenVerifier.toNationalFormat(user.getPhoneNumber()));
        }
        return request.getOtp() != null && otpService.validatePasswordResetOtp(user.getId(), request.getOtp());
    }

    /**
     * Chi gui ma qua email. Quen mat khau bang SDT khong di qua day: client tu xac minh
     * SDT bang Firebase Phone Auth roi goi reset-password kem firebaseIdToken.
     */
    private void sendPasswordResetOtp(User user, String otp) {
        if (user.getEmail() != null && !user.getEmail().isBlank()) {
            resendEmailService.sendOtpEmail(user.getEmail(), otp);
        }
    }


    @Override
    public AuthResponse register(RegisterRequest request) {
        log.info("Processing registration for phone: {}", request.getPhoneNumber());
        // Luồng cũ không xác minh SĐT/email nên không được lấy lại từ tài khoản bị từ chối.
        if (userRepository.findByPhoneNumber(request.getPhoneNumber()).isPresent()) {
            log.warn("Registration failed: Phone {} already exists", request.getPhoneNumber());
            return AuthResponse.builder().status(400).message("Phone number already exists").build();
        }
        if (request.getEmail() != null && !request.getEmail().trim().isEmpty()) {
            if (userRepository.findByEmail(request.getEmail()).isPresent()) {
                log.warn("Registration failed: Email {} already exists", request.getEmail());
                return AuthResponse.builder().status(400).message("Email already exists").build();
            }
        }

        User user = User.builder()
                .phoneNumber(request.getPhoneNumber())
                .email(request.getEmail() != null && !request.getEmail().trim().isEmpty() ? request.getEmail() : null)
                .passwordHash(passwordEncoder.encode(request.getPassword()))
                .displayName(request.getDisplayName())
                .isPhoneVerified(false)
                .loginType(LoginType.LOCAL)
                .build();

        userRepository.save(user);

        log.info("User registered successfully: {}", request.getPhoneNumber());
        return createTokensForUser(user);
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse registerDriver(DriverRegisterRequest request) {
        log.info("Processing driver registration for phone: {}", request.getPhoneNumber());
        String verifiedPhone = otpService.getPhoneFromRegistrationToken(request.getPhoneVerificationToken());
        if (verifiedPhone == null
                || !verifiedPhone.equals(FirebasePhoneTokenVerifier.toNationalFormat(request.getPhoneNumber()))) {
            return AuthResponse.builder().status(400)
                    .message("Số điện thoại chưa được xác minh hoặc phiên xác minh đã hết hạn, vui lòng xác minh lại").build();
        }
        if (isPhoneTaken(request.getPhoneNumber())) {
            return AuthResponse.builder().status(400).message("Phone number already exists").build();
        }
        if (driverRepository.findByNationalId(request.getNationalId()).isPresent()) {
            return AuthResponse.builder().status(400).message("National ID already exists").build();
        }
        if (driverRepository.findByLicenseNumber(request.getLicenseNumber()).isPresent()) {
            return AuthResponse.builder().status(400).message("License number already exists").build();
        }
        releasePhoneFromRejectedHolder(request.getPhoneNumber());

        Role driverRole = roleRepository.findByName(RoleType.DRIVER)
                .orElseGet(() -> roleRepository.save(Role.builder().name(RoleType.DRIVER).build()));
        User user = userRepository.save(User.builder()
                .phoneNumber(request.getPhoneNumber())
                .passwordHash(passwordEncoder.encode(request.getPassword()))
                .displayName(request.getFullName())
                .roles(new HashSet<>(Set.of(driverRole)))
                .status(UserStatus.ACTIVE)
                .isRoleSelected(true)
                // Da xac minh qua Firebase o /register/phone-verify (kiem tra token o tren).
                .isPhoneVerified(true)
                .isEmailVerified(false)
                .loginType(LoginType.LOCAL)
                .build());

        Driver driver = driverRepository.save(Driver.builder()
                .user(user)
                .fullName(request.getFullName())
                .nationalId(request.getNationalId())
                .nationalIdFrontUrl(PENDING_DRIVER_DOCUMENT_URL)
                .nationalIdBackUrl(PENDING_DRIVER_DOCUMENT_URL)
                .licenseNumber(request.getLicenseNumber())
                .licenseClass(request.getLicenseClass() == null || request.getLicenseClass().isBlank()
                        ? "PENDING" : request.getLicenseClass())
                .licenseFrontUrl(PENDING_DRIVER_DOCUMENT_URL)
                .licenseBackUrl(PENDING_DRIVER_DOCUMENT_URL)
                .verifyStatus(VerifyStatus.PENDING)
                .driverStatus(DriverStatus.NONE)
                .build());

        userEventPublisherService.publishDriverCreated(DriverUserCreatedEvent.builder()
                .userId(user.getId())
                .email(user.getEmail())
                .phoneNumber(user.getPhoneNumber())
                .displayName(driver.getFullName())
                .licenseNumber(driver.getLicenseNumber())
                .licenseClass(driver.getLicenseClass())
                .nationalId(driver.getNationalId())
                .build());

        // Token chi dung mot lan; xoa sau khi tao tai khoan thanh cong de loi
        // (vd trung CCCD) khong bat nguoi dung xac minh lai SDT.
        otpService.deletePhoneRegistrationToken(request.getPhoneVerificationToken());
        log.info("Driver registration completed for user: {}", user.getId());
        return createTokensForUser(user);
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse registerEnterprise(EnterpriseRegisterRequest request) {
        log.info("Processing enterprise registration for company: {}", request.getCompanyLegalName());
        String verifiedPhone = otpService.getPhoneFromRegistrationToken(request.getPhoneVerificationToken());
        if (verifiedPhone == null
                || !verifiedPhone.equals(FirebasePhoneTokenVerifier.toNationalFormat(request.getPhoneNumber()))) {
            return AuthResponse.builder().status(400)
                    .message("Số điện thoại chưa được xác minh hoặc phiên xác minh đã hết hạn, vui lòng xác minh lại").build();
        }
        
        if (isPhoneTaken(verifiedPhone)) {
            log.warn("Enterprise registration failed: Phone {} already exists", request.getPhoneNumber());
            return AuthResponse.builder().status(400).message("Phone number already exists").build();
        }
        
        if (enterpriseRepository.findByTaxCode(request.getTaxCode()).isPresent()) {
            log.warn("Enterprise registration failed: Tax code {} already exists", request.getTaxCode());
            return AuthResponse.builder().status(400).message("Tax code already exists").build();
        }

        releasePhoneFromRejectedHolder(verifiedPhone);

        // 1. Create User
        User user = User.builder()
                .phoneNumber(verifiedPhone) // dang 0xxxxxxxxx nhu moi SDT trong DB
                .passwordHash(passwordEncoder.encode(request.getPassword()))
                .displayName(request.getCompanyLegalName()) // Map companyLegalName to displayName
                .isPhoneVerified(true)
                .loginType(LoginType.LOCAL)
                .build();

        // Assign the business role to the enterprise account.
        Optional<Role> roleOpt = roleRepository.findByName(RoleType.BUSINESS);
        Role role = roleOpt.orElseGet(() -> roleRepository.save(Role.builder().name(RoleType.BUSINESS).build()));
        user.getRoles().add(role);
        user.setRoleSelected(true);
        
        userRepository.save(user);

        // 2. Create Enterprise
        Enterprise enterprise = Enterprise.builder()
                .user(user)
                .companyLegalName(request.getCompanyLegalName())
                .taxCode(request.getTaxCode())
                .build();
        enterprise.setLongitude(request.getLongitude());
        enterprise.setLatitude(request.getLatitude());
        enterprise.setStreetAddress(request.getStreetAddress());
        enterprise.setBusinessLicenseUrl(request.getBusinessLicenseUrl() != null ? request.getBusinessLicenseUrl() : "");
        enterprise.setVerifyStatus(VerifyStatus.PENDING);
                
        enterpriseRepository.save(enterprise);
        user.setEnterpriseProfile(enterprise);

        // 3. Publish to RabbitMQ
        EnterpriseCreatedMessage message = EnterpriseCreatedMessage.builder()
                .enterpriseId(enterprise.getId())
                .userId(user.getId())
                .email(user.getEmail())
                .phoneNumber(user.getPhoneNumber())
                .companyLegalName(enterprise.getCompanyLegalName())
                .taxCode(enterprise.getTaxCode())
                .streetAddress(enterprise.getStreetAddress())
                .longitude(enterprise.getLongitude())
                .latitude(enterprise.getLatitude())
                .createdAt(Instant.now())
                .build();
                
        enterpriseMessagePublisher.publishEnterpriseCreatedEvent(message);

        userEventPublisherService.publishBusinessCreated(BusinessUserCreatedEvent.builder()
                .userId(user.getId())
                .email(user.getEmail())
                .phoneNumber(user.getPhoneNumber())
                .displayName(user.getDisplayName())
                .build());

        // Nhu registerDriver: token dung mot lan, xoa sau khi tao xong de loi giua chung
        // (vd trung ma so thue) khong bat xac minh lai SDT.
        otpService.deletePhoneRegistrationToken(request.getPhoneVerificationToken());
        log.info("Enterprise registered successfully: {}", enterprise.getId());
        return createTokensForUser(user);
    }

    @Override
    public AuthResponse logout(LogoutRequest request) {
        log.info("Processing logout for refresh token");
        Optional<Session> sessionOpt = sessionRepository.findByRefreshToken(request.getRefreshToken());
        if (sessionOpt.isPresent()) {
            sessionRepository.delete(sessionOpt.get());
            log.info("Session deleted successfully during logout");
        } else {
            log.warn("Logout attempted with invalid or already deleted refresh token");
        }
        return AuthResponse.builder().status(200).message("Logged out successfully").build();
    }

    @Override
    public AuthResponse refresh(RefreshRequest request) {
        log.info("Processing token refresh");
        Optional<Session> sessionOpt = sessionRepository.findByRefreshToken(request.getRefreshToken());
        if (sessionOpt.isEmpty()) {
            log.warn("Refresh failed: Invalid refresh token");
            return AuthResponse.builder().status(401).message("Invalid refresh token").build();
        }

        Session session = sessionOpt.get();
        if (session.getExpiresAt().isBefore(Instant.now())) {
            log.warn("Refresh failed: Refresh token expired");
            sessionRepository.delete(session);
            return AuthResponse.builder().status(401).message("Refresh token expired").build();
        }

        User user = session.getUser();
        if (user.isAdminLockActive()) {
            // Lúc khoá đã xoá session; chốt chặn này cho refresh chạy đua với lệnh khoá.
            log.warn("Refresh refused: user {} is locked by an administrator", user.getId());
            sessionRepository.delete(session);
            return adminLockedResponse(user);
        }
        String newAccessToken = tokenProvider.generateTokenFromUser(user, session.getId());
        String newRefreshToken = UUID.randomUUID().toString();

        // Update session with new refresh token and extend expiration
        session.setRefreshToken(newRefreshToken);
        session.setExpiresAt(Instant.now().plusMillis(refreshExpirationMs));
        sessionRepository.save(session);

        TokenResponse tokenResponse = TokenResponse.builder()
                .accessToken(newAccessToken)
                .refreshToken(newRefreshToken)
                .tokenType("Bearer")
                .expiresIn(tokenProvider.getJwtExpirationMs() / 1000)
                .refreshTokenExpiresAt(session.getExpiresAt().toEpochMilli())
                .isRoleSelected(user.isRoleSelected())
                .build();

        log.info("Token refreshed successfully for user: {}", user.getId());
        return AuthResponse.builder().status(200).message("Token refreshed successfully").data(tokenResponse).build();
    }

    /**
     * Tai xe va doanh nghiep khong con khai email (2026-10-17); email cu trong DB chua
     * xac minh nen khong duoc dung de dang nhap / dat lai mat khau: ai do tung khai nham
     * email cua nguoi khac thi chu email co the chiem tai khoan. Email da xac minh
     * (admin, demo, doi email tren web) van dung binh thuong.
     */
    private Optional<User> findByLoginIdentifier(String username) {
        return userRepository.findByUsername(username)
                .filter(user -> username.equals(user.getPhoneNumber()) || user.isEmailVerified());
    }

    @Override
    public AuthResponse checkExists(CheckExistsRequest request) {
        if (request.getPhoneNumber() != null && isPhoneTaken(request.getPhoneNumber())) {
            return AuthResponse.builder().status(400).message("Số điện thoại đã tồn tại").build();
        }
        if (request.getEmail() != null && !request.getEmail().isEmpty()
                && isEmailTaken(request.getEmail())) {
            return AuthResponse.builder().status(400).message("Email đã tồn tại").build();
        }
        if (request.getNationalId() != null && !request.getNationalId().isEmpty()
                && driverRepository.findByNationalId(request.getNationalId()).isPresent()) {
            return AuthResponse.builder().status(400).message("Số CCCD đã được đăng ký").build();
        }
        return AuthResponse.builder().status(200).message("Tài khoản chưa tồn tại").build();
    }

    /**
     * 403 cho tài khoản bị admin khoá - message tiếng Việt kèm lý do để app/web
     * hiện thẳng cho người dùng; data.code để client phân biệt với lỗi khác.
     */
    /**
     * Đăng nhập nhầm ứng dụng (vd. tài khoản doanh nghiệp vào app tài xế): báo rõ phải
     * dùng ứng dụng nào, và không tạo phiên. Null nếu không yêu cầu vai trò hoặc có đủ.
     */
    private AuthResponse wrongAppResponse(User user, String requiredRole) {
        if (requiredRole == null || requiredRole.isBlank()) return null;
        RoleType required;
        try {
            required = RoleType.valueOf(requiredRole.trim().toUpperCase());
        } catch (IllegalArgumentException e) {
            return AuthResponse.builder().status(400).message("Vai trò yêu cầu không hợp lệ").build();
        }
        java.util.Set<RoleType> roles = user.getRoles().stream()
                .map(fit.iuh.se.iamservice.model.Role::getName)
                .collect(java.util.stream.Collectors.toSet());
        if (roles.contains(required)) return null;

        String accountKind = roles.contains(RoleType.BUSINESS) ? "doanh nghiệp"
                : roles.contains(RoleType.SUPER_ADMIN) ? "quản trị"
                : roles.contains(RoleType.DRIVER) ? "tài xế" : "chưa có vai trò";
        String hint = switch (required) {
            case DRIVER -> "Ứng dụng này chỉ dành cho tài xế. Vui lòng đăng nhập trên web Vector, hoặc đăng ký tài khoản tài xế bằng số điện thoại khác.";
            case BUSINESS -> roles.contains(RoleType.DRIVER)
                    ? "Trang này chỉ dành cho doanh nghiệp. Tài xế vui lòng đăng nhập trên ứng dụng Vector Driver."
                    : "Trang này chỉ dành cho doanh nghiệp.";
            case SUPER_ADMIN -> "Trang này chỉ dành cho quản trị viên.";
        };
        return AuthResponse.builder()
                .status(403)
                .message("Đây là tài khoản " + accountKind + ". " + hint)
                .data(java.util.Map.of("code", "WRONG_APP"))
                .build();
    }

    private AuthResponse adminLockedResponse(User user) {
        String reason = user.getAdminLockReason() != null
                ? user.getAdminLockReason().trim().replaceAll("[.\\s]+$", "") : "";
        String message = "Tài khoản của bạn đã bị quản trị viên khoá"
                + (reason.isEmpty() ? "" : ". Lý do: " + reason)
                + ". Vui lòng liên hệ bộ phận hỗ trợ Vector để được giải quyết.";
        return AuthResponse.builder()
                .status(403)
                .message(message)
                .data(java.util.Map.of("code", "ACCOUNT_LOCKED"))
                .build();
    }

    private AuthResponse createTokensForUser(User user) {
        // Mot tai khoan chi duoc dang nhap tren 1 thiet bi tai 1 thoi diem: dang
        // nhap moi thu hoi (va da cung, xem revokeAllSessions) moi session cu.
        revokeAllSessions(user.getId());

        String refreshToken = UUID.randomUUID().toString();
        Instant refreshExpiresAt = Instant.now().plusMillis(refreshExpirationMs);

        Session session = Session.builder()
                .user(user)
                .refreshToken(refreshToken)
                .expiresAt(refreshExpiresAt)
                .build();
        session = sessionRepository.save(session);

        // sid (id cua session vua tao) duoc nhung vao JWT sau khi da co id tu DB.
        String accessToken = tokenProvider.generateTokenFromUser(user, session.getId());

        TokenResponse tokenResponse = TokenResponse.builder()
                .accessToken(accessToken)
                .refreshToken(refreshToken)
                .tokenType("Bearer")
                .expiresIn(tokenProvider.getJwtExpirationMs() / 1000)
                .refreshTokenExpiresAt(refreshExpiresAt.toEpochMilli())
                .isRoleSelected(user.isRoleSelected())
                .build();

        return AuthResponse.builder().status(200).message("Success").data(tokenResponse).build();
    }

    @Override
    public AuthResponse getMe(UUID userId) {
        log.info("Fetching user details for ID: {}", userId);
        Optional<User> userOpt = userRepository.findById(userId);
        if (userOpt.isEmpty()) {
            log.warn("Fetch failed: User ID {} not found", userId);
            return AuthResponse.builder().status(404).message("User not found").build();
        }

        User user = userOpt.get();
        Optional<Driver> driverProfile = driverRepository.findByUserId(userId);
        Optional<Enterprise> enterpriseProfile = enterpriseRepository.findByUserId(userId);

        java.util.Set<String> roles = user.getRoles().stream()
                .map(role -> role.getName().name())
                .collect(Collectors.toSet());

        UserResponse userResponse = UserResponse.builder()
                .id(user.getId())
                .phoneNumber(user.getPhoneNumber())
                .email(user.getEmail())
                .displayName(user.getDisplayName())
                .avatarUrl(user.getAvatarUrl())
                .isPhoneVerified(user.isPhoneVerified())
                .isEmailVerified(user.isEmailVerified())
                .isRoleSelected(user.isRoleSelected())
                .status(user.getStatus())
                .loginType(user.getLoginType())
                .driverStatus(driverProfile
                        .map(Driver::getDriverStatus)
                        .orElse(DriverStatus.NONE))
                .driverProfile(driverProfile
                        .map(driver -> DriverProfileResponse.builder()
                                .id(driver.getId())
                                .fullName(driver.getFullName())
                                .verifyStatus(driver.getVerifyStatus())
                                .rejectReason(driver.getVerifyStatus() == VerifyStatus.REJECTED ? driver.getRejectReason() : null)
                                .driverStatus(driver.getDriverStatus())
                                .build())
                        .orElse(null))
                .enterpriseProfile(enterpriseProfile
                        .map(enterprise -> EnterpriseProfileResponse.builder()
                                .id(enterprise.getId())
                                .companyLegalName(enterprise.getCompanyLegalName())
                                .taxCode(enterprise.getTaxCode())
                                .longitude(enterprise.getLongitude())
                                .latitude(enterprise.getLatitude())
                                .streetAddress(enterprise.getStreetAddress())
                                .verifyStatus(enterprise.getVerifyStatus())
                                .rejectReason(enterprise.getVerifyStatus() == VerifyStatus.REJECTED ? enterprise.getRejectReason() : null)
                                .build())
                        .orElse(null))
                .roles(roles)
                .build();

        return AuthResponse.builder().status(200).message("Success").data(userResponse).build();
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse updateProfile(UUID userId, UpdateProfileRequest request) {
        Optional<User> userOpt = userRepository.findById(userId);
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("User not found").build();
        }

        User user = userOpt.get();
        if (request.getDisplayName() != null) {
            String trimmed = request.getDisplayName().trim();
            if (trimmed.isEmpty()) {
                return AuthResponse.builder().status(400).message("Tên hiển thị không được để trống").build();
            }
            user.setDisplayName(trimmed);
        }
        if (request.getAvatarUrl() != null) {
            user.setAvatarUrl(request.getAvatarUrl().trim());
        }
        userRepository.save(user);

        log.info("Profile updated for user {}", userId);
        return getMe(userId);
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse changePassword(UUID userId, ChangePasswordRequest request) {
        Optional<User> userOpt = userRepository.findById(userId);
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("User not found").build();
        }

        User user = userOpt.get();
        if (user.getLoginType() != LoginType.LOCAL || user.getPasswordHash() == null) {
            return AuthResponse.builder().status(400)
                    .message("Tài khoản đăng nhập bằng mạng xã hội, không thể đổi mật khẩu tại đây").build();
        }
        if (!passwordEncoder.matches(request.getCurrentPassword(), user.getPasswordHash())) {
            return AuthResponse.builder().status(400).message("Mật khẩu hiện tại không đúng").build();
        }

        user.setPasswordHash(passwordEncoder.encode(request.getNewPassword()));
        userRepository.save(user);
        revokeAllSessions(user.getId());

        log.info("Password changed for user {}", userId);
        return AuthResponse.builder().status(200).message("Đổi mật khẩu thành công. Vui lòng đăng nhập lại.").build();
    }

    @Override
    public AuthResponse requestEmailChange(UUID userId, RequestEmailChangeRequest request) {
        Optional<User> userOpt = userRepository.findById(userId);
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("User not found").build();
        }

        User user = userOpt.get();
        String newEmail = request.getNewEmail().trim();
        if (newEmail.equalsIgnoreCase(user.getEmail())) {
            return AuthResponse.builder().status(400).message("Email mới trùng với email hiện tại").build();
        }
        if (isEmailTaken(newEmail)) {
            return AuthResponse.builder().status(400).message("Email đã được sử dụng").build();
        }

        String otp = otpService.generateOtp(emailChangeOtpTarget(userId, newEmail), ACCOUNT_CHANGE_OTP_EXPIRY_MINUTES);
        resendEmailService.sendOtpEmail(newEmail, otp, "Your Vector email verification code",
                "<p>Your verification code to update your Vector account email is <strong>" + otp
                        + "</strong>.</p><p>It expires in 10 minutes. If you did not request this, you can ignore this email.</p>");

        log.info("Email change verification code issued for user {}", userId);
        return AuthResponse.builder().status(200).message("Mã xác thực đã được gửi tới email mới").build();
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse confirmEmailChange(UUID userId, ConfirmEmailChangeRequest request) {
        Optional<User> userOpt = userRepository.findById(userId);
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("User not found").build();
        }

        User user = userOpt.get();
        String newEmail = request.getNewEmail().trim();
        if (!otpService.validateOtp(emailChangeOtpTarget(userId, newEmail), request.getOtp())) {
            return AuthResponse.builder().status(400).message("Mã xác thực không đúng hoặc đã hết hạn").build();
        }
        if (isEmailTaken(newEmail)) {
            return AuthResponse.builder().status(400).message("Email đã được sử dụng").build();
        }

        releaseEmailFromRejectedHolder(newEmail);
        user.setEmail(newEmail);
        user.setEmailVerified(true);
        userRepository.save(user);

        log.info("Email changed for user {}", userId);
        return getMe(userId);
    }

    /**
     * Chi kiem tra so moi hop le va chua ai dung, KHONG gui SMS: client goi Firebase gui ma
     * sau khi buoc nay ok, roi xac nhan bang confirmPhoneChange.
     */
    @Override
    public AuthResponse requestPhoneChange(UUID userId, RequestPhoneChangeRequest request) {
        Optional<User> userOpt = userRepository.findById(userId);
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("User not found").build();
        }

        User user = userOpt.get();
        String newPhone = FirebasePhoneTokenVerifier.toNationalFormat(request.getNewPhoneNumber());
        if (newPhone.equals(FirebasePhoneTokenVerifier.toNationalFormat(user.getPhoneNumber()))) {
            return AuthResponse.builder().status(400).message("Số điện thoại mới trùng với số hiện tại").build();
        }
        if (isPhoneTaken(newPhone)) {
            return AuthResponse.builder().status(400).message("Số điện thoại đã được sử dụng").build();
        }
        return AuthResponse.builder().status(200).message("Có thể đổi sang số điện thoại này").build();
    }

    /** So moi lay tu Firebase ID token (da nhap dung ma SMS), khong tin so client gui len. */
    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse confirmPhoneChange(UUID userId, FirebasePhoneTokenRequest request) {
        Optional<User> userOpt = userRepository.findById(userId);
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("User not found").build();
        }

        String newPhone = verifiedPhoneOrNull(request.getFirebaseIdToken());
        if (newPhone == null) {
            return AuthResponse.builder().status(400).message("Xác minh số điện thoại không hợp lệ hoặc đã hết hạn").build();
        }
        User user = userOpt.get();
        if (newPhone.equals(FirebasePhoneTokenVerifier.toNationalFormat(user.getPhoneNumber()))) {
            return AuthResponse.builder().status(400).message("Số điện thoại mới trùng với số hiện tại").build();
        }
        if (isPhoneTaken(newPhone)) {
            return AuthResponse.builder().status(400).message("Số điện thoại đã được sử dụng").build();
        }

        releasePhoneFromRejectedHolder(newPhone);
        user.setPhoneNumber(newPhone);
        user.setPhoneVerified(true);
        userRepository.save(user);

        log.info("Phone number changed for user {}", userId);
        return getMe(userId);
    }

    /** Kiem tra truoc khi app goi Firebase gui SMS - so da dang ky thi khong ton tin nhan. */
    @Override
    public AuthResponse checkRegistrationPhone(RegisterPhoneCheckRequest request) {
        String phone = FirebasePhoneTokenVerifier.toNationalFormat(request.getPhoneNumber());
        if (isPhoneTaken(phone)) {
            return AuthResponse.builder().status(400)
                    .message("Số điện thoại này đã được đăng ký, vui lòng dùng số khác").build();
        }
        return AuthResponse.builder().status(200).message("Số điện thoại có thể đăng ký").build();
    }

    @Override
    public AuthResponse verifyRegistrationPhone(FirebasePhoneTokenRequest request) {
        String phone = verifiedPhoneOrNull(request.getFirebaseIdToken());
        if (phone == null) {
            return AuthResponse.builder().status(400).message("Xác minh số điện thoại không hợp lệ hoặc đã hết hạn").build();
        }
        if (isPhoneTaken(phone)) {
            return AuthResponse.builder().status(400)
                    .message("Số điện thoại này đã được đăng ký, vui lòng dùng số khác").build();
        }

        String token = UUID.randomUUID().toString();
        otpService.savePhoneRegistrationToken(token, phone, REGISTER_PHONE_TOKEN_EXPIRY_MINUTES);
        return AuthResponse.builder().status(200).message("Đã xác minh số điện thoại")
                .data(PhoneVerificationTokenResponse.builder()
                        .phoneVerificationToken(token)
                        .expiresInSeconds(REGISTER_PHONE_TOKEN_EXPIRY_MINUTES * 60L)
                        .build())
                .build();
    }

    /**
     * Xac minh SDT DANG gan voi tai khoan (khac luong doi so): Firebase ID token phai
     * chung minh dung so hien tai cua tai khoan.
     */
    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse confirmPhoneVerification(UUID userId, FirebasePhoneTokenRequest request) {
        Optional<User> userOpt = userRepository.findById(userId);
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("User not found").build();
        }
        User user = userOpt.get();
        String phone = user.getPhoneNumber();
        if (phone == null || phone.isBlank()) {
            return AuthResponse.builder().status(400).message("Tài khoản chưa có số điện thoại").build();
        }
        if (user.isPhoneVerified()) {
            return getMe(userId);
        }
        String verifiedPhone = verifiedPhoneOrNull(request.getFirebaseIdToken());
        if (verifiedPhone == null || !verifiedPhone.equals(FirebasePhoneTokenVerifier.toNationalFormat(phone))) {
            return AuthResponse.builder().status(400)
                    .message("Xác minh không khớp với số điện thoại của tài khoản hoặc đã hết hạn").build();
        }

        user.setPhoneVerified(true);
        userRepository.save(user);
        log.info("Phone number verified for user {}", userId);
        return getMe(userId);
    }

    private String verifiedPhoneOrNull(String firebaseIdToken) {
        try {
            return firebasePhoneTokenVerifier.verifyPhoneNumber(firebaseIdToken);
        } catch (FirebasePhoneTokenVerifier.InvalidPhoneTokenException exception) {
            log.warn("Rejected Firebase phone token: {}", exception.getMessage());
            return null;
        }
    }

    /**
     * Doanh nghiệp bị từ chối KYC nộp lại: thay giấy phép (và sửa tên/MST nếu sai),
     * hồ sơ quay về PENDING để admin duyệt lại. Chỉ khi đang REJECTED - hồ sơ đang
     * chờ hoặc đã duyệt thì không cho tự sửa.
     */
    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse resubmitEnterprise(UUID userId, EnterpriseResubmitRequest request) {
        Optional<Enterprise> enterpriseOpt = enterpriseRepository.findByUserId(userId);
        if (enterpriseOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("Không tìm thấy hồ sơ doanh nghiệp").build();
        }
        Enterprise enterprise = enterpriseOpt.get();
        if (enterprise.getVerifyStatus() != VerifyStatus.REJECTED) {
            return AuthResponse.builder().status(409).message("Chỉ nộp lại được khi hồ sơ đã bị từ chối").build();
        }
        String taxCode = request.getTaxCode() != null ? request.getTaxCode().trim() : "";
        if (!taxCode.isEmpty() && !taxCode.equals(enterprise.getTaxCode())) {
            if (enterpriseRepository.findByTaxCode(taxCode).isPresent()) {
                return AuthResponse.builder().status(400).message("Mã số thuế đã được đăng ký").build();
            }
            enterprise.setTaxCode(taxCode);
        }
        if (request.getCompanyLegalName() != null && !request.getCompanyLegalName().isBlank()) {
            enterprise.setCompanyLegalName(request.getCompanyLegalName().trim());
        }
        enterprise.setBusinessLicenseUrl(request.getBusinessLicenseUrl().trim());
        enterprise.setVerifyStatus(VerifyStatus.PENDING);
        enterprise.setRejectReason(null);
        enterprise.setVerifiedBy(null);
        enterprise.setVerifiedAt(null);
        enterpriseRepository.save(enterprise);

        log.info("Enterprise {} resubmitted KYC documents", enterprise.getId());
        return getMe(userId);
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse updateEnterpriseAddress(UUID userId, UpdateEnterpriseAddressRequest request) {
        Optional<Enterprise> enterpriseOpt = enterpriseRepository.findByUserId(userId);
        if (enterpriseOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("Không tìm thấy hồ sơ doanh nghiệp").build();
        }

        Enterprise enterprise = enterpriseOpt.get();
        enterprise.setStreetAddress(request.getStreetAddress().trim());
        enterprise.setLongitude(request.getLongitude());
        enterprise.setLatitude(request.getLatitude());
        enterpriseRepository.save(enterprise);

        log.info("Enterprise address updated for user {}", userId);
        return getMe(userId);
    }

    /**
     * Cap access token cho driver-simulator: KHONG tao dong Session nao, nen
     * co che single-session (chi nhin vao bang sessions/Redis "revoked:sid:*")
     * khong bao gio thay/dung toi no. Nho vay simulator co the bam vi tri gia
     * lap cho mot tai khoan driver test trong khi app mobile that cung dang
     * dang nhap chinh tai khoan do de test nhan cuoc - hai ben khong tranh
     * chap session cua nhau. Endpoint goi ham nay da tu chan ngoai moi truong
     * dev qua AuthController (property + X-Internal-Api-Key), khong lap lai o
     * day.
     */
    @Override
    public AuthResponse issueSimulatorToken(SimulatorTokenRequest request) {
        Optional<User> userOpt = userRepository.findByUsername(request.getUsername());
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("Không tìm thấy tài khoản").build();
        }

        User user = userOpt.get();
        boolean isDriver = user.getRoles().stream().anyMatch(role -> role.getName() == RoleType.DRIVER);
        if (!isDriver) {
            return AuthResponse.builder().status(403).message("Chỉ cấp token giả lập cho tài khoản tài xế").build();
        }
        if (user.isAdminLockActive()) {
            return adminLockedResponse(user);
        }

        String accessToken = tokenProvider.generateTokenFromUser(user);
        TokenResponse tokenResponse = TokenResponse.builder()
                .accessToken(accessToken)
                .refreshToken(null)
                .tokenType("Bearer")
                .expiresIn(tokenProvider.getJwtExpirationMs() / 1000)
                .refreshTokenExpiresAt(0)
                .isRoleSelected(user.isRoleSelected())
                .build();

        log.info("Issued simulator-only access token for driver test account {}", user.getId());
        return AuthResponse.builder().status(200).message("Success").data(tokenResponse).build();
    }

    private String emailChangeOtpTarget(UUID userId, String newEmail) {
        return "EMAIL_CHANGE_" + userId + "_" + newEmail.toLowerCase();
    }

}
