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
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Optional;
import java.util.UUID;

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
        Optional<User> userOpt = userRepository.findByUsername(request.getUsername());
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(401).message("Invalid credentials").build();
        }

        User user = userOpt.get();
        if (user.getStatus() == UserStatus.LOCKED) {
            if (user.getLockedUntil() != null && Instant.now().isBefore(user.getLockedUntil())) {
                return AuthResponse.builder().status(403).message("Account is locked").build();
            } else {
                user.setStatus(UserStatus.ACTIVE);
                user.setFailedLoginAttempts(0);
                user.setLockedUntil(null);
            }
        }

        if (!passwordEncoder.matches(request.getPassword(), user.getPasswordHash())) {
            int attempts = user.getFailedLoginAttempts() + 1;
            user.setFailedLoginAttempts(attempts);
            if (attempts >= 5) {
                user.setStatus(UserStatus.LOCKED);
                user.setLockedUntil(Instant.now().plus(15, ChronoUnit.MINUTES));
            }
            userRepository.save(user);
            return AuthResponse.builder().status(401).message("Invalid credentials").build();
        }

        user.setFailedLoginAttempts(0);
        userRepository.save(user);

        return createTokensForUser(user);
    }

    @Override
    public AuthResponse registerByPhone(PhoneRegisterRequest request) {
        if (userRepository.findByPhoneNumber(request.getPhoneNumber()).isPresent()) {
            return AuthResponse.builder().status(400).message("Phone number already exists").build();
        }

        String otp = otpService.generateOtp(request.getPhoneNumber(), 5);
        zaloZnsService.sendOtpSms(request.getPhoneNumber(), otp);

        otpService.saveRegisterToken(request.getPhoneNumber(), request.getPassword() + "|" + request.getDisplayName(), 10);

        return AuthResponse.builder().status(200).message("OTP sent to phone").build();
    }

    @Override
    @Transactional
    public AuthResponse verifyPhoneOtpAndRegister(OtpVerifyRequest request) {
        if (!otpService.validateOtp(request.getTarget(), request.getOtp())) {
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

        return createTokensForUser(user);
    }

    @Override
    public AuthResponse registerByEmail(EmailRegisterRequest request) {
        if (userRepository.findByEmail(request.getEmail()).isPresent()) {
            return AuthResponse.builder().status(400).message("Email already exists").build();
        }

        String otp = otpService.generateOtp(request.getEmail(), 5);
        resendEmailService.sendOtpEmail(request.getEmail(), otp);

        otpService.saveRegisterToken(request.getEmail(), request.getPassword() + "|" + request.getDisplayName(), 15);

        return AuthResponse.builder().status(200).message("OTP sent to email").build();
    }

    @Override
    public AuthResponse verifyEmailOtp(OtpVerifyRequest request) {
        if (!otpService.validateOtp(request.getTarget(), request.getOtp())) {
            return AuthResponse.builder().status(400).message("Invalid OTP").build();
        }

        String registerToken = UUID.randomUUID().toString();
        otpService.saveRegisterToken(registerToken, request.getTarget(), 15);

        return AuthResponse.builder().status(200).message("Email verified").data(registerToken).build();
    }

    @Override
    public AuthResponse socialLogin(SocialLoginRequest request) {
        if (!"GOOGLE".equalsIgnoreCase(request.getProvider())) {
            return AuthResponse.builder().status(400).message("Unsupported provider").build();
        }

        Optional<GoogleIdToken.Payload> payloadOpt = googleAuthService.verifyToken(request.getToken());
        if (payloadOpt.isEmpty()) {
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
