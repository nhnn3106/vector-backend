package fit.iuh.se.iamservice.service.impl;

import com.google.api.client.googleapis.auth.oauth2.GoogleIdToken;
import fit.iuh.se.iamservice.dto.request.*;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.TokenResponse;
import fit.iuh.se.iamservice.model.Session;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.UserStatus;
import fit.iuh.se.iamservice.repository.SessionRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.security.JwtTokenProvider;
import fit.iuh.se.iamservice.service.*;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Optional;
import java.util.UUID;

@Slf4j
@Service
public class AuthServiceImpl implements AuthService {

    private final UserRepository userRepository;
    private final SessionRepository sessionRepository;
    private final JwtTokenProvider tokenProvider;
    private final PasswordEncoder passwordEncoder;
    private final OtpService otpService;
    private final ZaloZnsService zaloZnsService;
    private final ResendEmailService resendEmailService;
    private final GoogleAuthService googleAuthService;

    public AuthServiceImpl(UserRepository userRepository, SessionRepository sessionRepository,
                           JwtTokenProvider tokenProvider, PasswordEncoder passwordEncoder,
                           OtpService otpService, ZaloZnsService zaloZnsService,
                           ResendEmailService resendEmailService, GoogleAuthService googleAuthService) {
        this.userRepository = userRepository;
        this.sessionRepository = sessionRepository;
        this.tokenProvider = tokenProvider;
        this.passwordEncoder = passwordEncoder;
        this.otpService = otpService;
        this.zaloZnsService = zaloZnsService;
        this.resendEmailService = resendEmailService;
        this.googleAuthService = googleAuthService;
    }

    @Override
    public AuthResponse login(LoginRequest request) {
        log.info("Attempting login for username: {}", request.getUsername());
        Optional<User> userOpt = userRepository.findByUsername(request.getUsername());
        if (userOpt.isEmpty()) {
            log.warn("Login failed: Username {} not found", request.getUsername());
            return AuthResponse.builder().status(401).message("Invalid credentials").build();
        }

        User user = userOpt.get();
        if (user.getStatus() == UserStatus.LOCKED) {
            if (user.getLockedUntil() != null && Instant.now().isBefore(user.getLockedUntil())) {
                log.warn("Login failed: User {} account is currently locked until {}", user.getId(), user.getLockedUntil());
                return AuthResponse.builder().status(403).message("Account is locked").build();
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

        log.info("User {} successfully logged in", user.getId());
        return createTokensForUser(user);
    }

    @Override
    public AuthResponse registerByPhone(PhoneRegisterRequest request) {
        log.info("Processing phone registration for: {}", request.getPhoneNumber());
        if (userRepository.findByPhoneNumber(request.getPhoneNumber()).isPresent()) {
            log.warn("Phone registration failed: Phone number {} already exists", request.getPhoneNumber());
            return AuthResponse.builder().status(400).message("Phone number already exists").build();
        }

        String otp = otpService.generateOtp(request.getPhoneNumber(), 5);
        zaloZnsService.sendOtpSms(request.getPhoneNumber(), otp);

        otpService.saveRegisterToken(request.getPhoneNumber(), request.getPassword() + "|" + request.getDisplayName(), 10);

        log.info("OTP sent successfully to phone: {}", request.getPhoneNumber());
        return AuthResponse.builder().status(200).message("OTP sent to phone").build();
    }

    @Override
    @Transactional
    public AuthResponse verifyPhoneOtpAndRegister(OtpVerifyRequest request) {
        log.info("Verifying phone OTP for: {}", request.getTarget());
        if (!otpService.validateOtp(request.getTarget(), request.getOtp())) {
            log.warn("Invalid OTP for phone: {}", request.getTarget());
            return AuthResponse.builder().status(400).message("Invalid OTP").build();
        }

        String savedData = otpService.getEmailFromRegisterToken(request.getTarget());
        if (savedData == null) {
            return AuthResponse.builder().status(400).message("Registration session expired").build();
        }

        String[] parts = savedData.split("\\|");
        String password = parts[0];
        String displayName = parts.length > 1 ? parts[1] : "";

        User user = User.builder()
                .phoneNumber(request.getTarget())
                .passwordHash(passwordEncoder.encode(password))
                .displayName(displayName)
                .isPhoneVerified(true)
                .build();

        userRepository.save(user);
        otpService.deleteRegisterToken(request.getTarget());

        log.info("User registered successfully via phone: {}", request.getTarget());
        return createTokensForUser(user);
    }

    @Override
    public AuthResponse registerByEmail(EmailRegisterRequest request) {
        log.info("Processing email registration for: {}", request.getEmail());
        if (userRepository.findByEmail(request.getEmail()).isPresent()) {
            log.warn("Email registration failed: Email {} already exists", request.getEmail());
            return AuthResponse.builder().status(400).message("Email already exists").build();
        }

        String otp = otpService.generateOtp(request.getEmail(), 5);
        resendEmailService.sendOtpEmail(request.getEmail(), otp);

        otpService.saveRegisterToken(request.getEmail(), request.getPassword() + "|" + request.getDisplayName(), 15);

        log.info("OTP sent successfully to email: {}", request.getEmail());
        return AuthResponse.builder().status(200).message("OTP sent to email").build();
    }

    @Override
    public AuthResponse verifyEmailOtp(OtpVerifyRequest request) {
        log.info("Verifying email OTP for: {}", request.getTarget());
        if (!otpService.validateOtp(request.getTarget(), request.getOtp())) {
            log.warn("Invalid OTP for email: {}", request.getTarget());
            return AuthResponse.builder().status(400).message("Invalid OTP").build();
        }

        String registerToken = UUID.randomUUID().toString();
        otpService.saveRegisterToken(registerToken, request.getTarget(), 15);

        log.info("Email verified successfully: {}", request.getTarget());
        return AuthResponse.builder().status(200).message("Email verified").data(registerToken).build();
    }

    @Override
    public AuthResponse socialLogin(SocialLoginRequest request) {
        log.info("Processing social login via provider: {}", request.getProvider());
        if (!"GOOGLE".equalsIgnoreCase(request.getProvider())) {
            log.warn("Unsupported social login provider: {}", request.getProvider());
            return AuthResponse.builder().status(400).message("Unsupported provider").build();
        }

        Optional<GoogleIdToken.Payload> payloadOpt = googleAuthService.verifyToken(request.getToken());
        if (payloadOpt.isEmpty()) {
            log.warn("Social login failed: Invalid token from provider {}", request.getProvider());
            return AuthResponse.builder().status(401).message("Invalid social token").build();
        }

        GoogleIdToken.Payload payload = payloadOpt.get();
        String email = payload.getEmail();

        Optional<User> userOpt = userRepository.findByEmail(email);
        if (userOpt.isPresent()) {
            User user = userOpt.get();
            if (user.getPhoneNumber() != null && user.isPhoneVerified()) {
                return createTokensForUser(user);
            }
        }

        String registerToken = UUID.randomUUID().toString();
        otpService.saveRegisterToken(registerToken, email, 15);

        log.info("Social login requires phone verification for email: {}", email);
        return AuthResponse.builder().status(428).message("Precondition Required: Phone number missing").data(registerToken).build();
    }

    private AuthResponse createTokensForUser(User user) {
        String accessToken = tokenProvider.generateTokenFromUser(user);
        String refreshToken = UUID.randomUUID().toString();

        Session session = Session.builder()
                .user(user)
                .refreshToken(refreshToken)
                .expiresAt(Instant.now().plus(30, ChronoUnit.DAYS))
                .build();
        sessionRepository.save(session);

        TokenResponse tokenResponse = TokenResponse.builder()
                .accessToken(accessToken)
                .refreshToken(refreshToken)
                .tokenType("Bearer")
                .expiresIn(1800) // 30 mins
                .build();

        return AuthResponse.builder().status(200).message("Success").data(tokenResponse).build();
    }
}
