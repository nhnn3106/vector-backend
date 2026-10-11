package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.dto.request.*;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.service.AuthService;
import jakarta.validation.Valid;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

@Slf4j
@RestController
@RequestMapping("/v1/auth")
public class AuthController {

    private final AuthService authService;

    /**
     * Chi driver-simulator dung, va chi ton tai o dev/test. KHONG dung
     * @Profile("dev") tren method - da co tien le trong payment-service
     * (WalletController) chung minh Spring bo qua @Profile o cap method,
     * khong chan duoc gi ca. Kiem tra tuong minh bang property + so sanh
     * hang so thoi gian (constant-time) voi khoa noi bo, tra 404 (khong phai
     * 403) khi tat de endpoint nay coi nhu khong ton tai ngoai dev.
     */
    @Value("${app.driver-simulator.enabled:false}")
    private boolean driverSimulatorEnabled;

    @Value("${app.internal-api-key:}")
    private String internalApiKey;

    public AuthController(AuthService authService) {
        this.authService = authService;
    }

    @PostMapping("/login")
    public ResponseEntity<AuthResponse> login(@Valid @RequestBody LoginRequest request) {
        log.info("Received login request for user: {}", request.getUsername());
        AuthResponse response = authService.login(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/forgot-password")
    public ResponseEntity<AuthResponse> forgotPassword(@Valid @RequestBody ForgotPasswordRequest request) {
        AuthResponse response = authService.forgotPassword(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/reset-password")
    public ResponseEntity<AuthResponse> resetPassword(@Valid @RequestBody ResetPasswordRequest request) {
        AuthResponse response = authService.resetPassword(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/register")
    public ResponseEntity<AuthResponse> register(@Valid @RequestBody RegisterRequest request) {
        log.info("Received registration request for phone: {}", request.getPhoneNumber());
        AuthResponse response = authService.register(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/register-driver")
    public ResponseEntity<AuthResponse> registerDriver(@Valid @RequestBody DriverRegisterRequest request) {
        log.info("Received driver registration request for phone: {}", request.getPhoneNumber());
        AuthResponse response = authService.registerDriver(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    /**
     * Buoc 1 dang ky tai xe: kiem SDT chua duoc dung TRUOC khi app goi Firebase gui SMS
     * (khong ton tin nhan cho so da dang ky). Public vi chua dang nhap.
     */
    @PostMapping("/register/phone-check")
    public ResponseEntity<AuthResponse> checkRegistrationPhone(@Valid @RequestBody RegisterPhoneCheckRequest request) {
        AuthResponse response = authService.checkRegistrationPhone(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    /** Buoc 2: doi Firebase ID token (da nhap dung ma SMS) lay phoneVerificationToken cho register-driver. */
    @PostMapping("/register/phone-verify")
    public ResponseEntity<AuthResponse> verifyRegistrationPhone(@Valid @RequestBody FirebasePhoneTokenRequest request) {
        AuthResponse response = authService.verifyRegistrationPhone(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/register-enterprise")
    public ResponseEntity<AuthResponse> registerEnterprise(@Valid @RequestBody EnterpriseRegisterRequest request) {
        log.info("Received enterprise registration request for company: {}", request.getCompanyLegalName());
        AuthResponse response = authService.registerEnterprise(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/check-exists")
    public ResponseEntity<AuthResponse> checkExists(@Valid @RequestBody CheckExistsRequest request) {
        log.info("Received check exists request");
        AuthResponse response = authService.checkExists(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/logout")
    public ResponseEntity<AuthResponse> logout(@Valid @RequestBody LogoutRequest request) {
        log.info("Received logout request");
        AuthResponse response = authService.logout(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/refresh")
    public ResponseEntity<AuthResponse> refresh(@Valid @RequestBody RefreshRequest request) {
        log.info("Received token refresh request");
        AuthResponse response = authService.refresh(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/social")
    public ResponseEntity<AuthResponse> socialLogin(@Valid @RequestBody SocialLoginRequest request) {
        log.info("Received social login request for provider: {}", request.getProvider());
        AuthResponse response = authService.socialLogin(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/simulator-token")
    public ResponseEntity<AuthResponse> issueSimulatorToken(
            @RequestHeader(value = "X-Internal-Api-Key", required = false) String providedKey,
            @Valid @RequestBody SimulatorTokenRequest request) {
        if (!driverSimulatorEnabled || !isValidInternalKey(providedKey)) {
            return ResponseEntity.notFound().build();
        }
        log.info("Received driver-simulator token request for username: {}", request.getUsername());
        AuthResponse response = authService.issueSimulatorToken(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    private boolean isValidInternalKey(String provided) {
        if (internalApiKey.isEmpty() || provided == null) {
            return false;
        }
        return MessageDigest.isEqual(
                provided.getBytes(StandardCharsets.UTF_8),
                internalApiKey.getBytes(StandardCharsets.UTF_8)
        );
    }

    @GetMapping("/me")
    public ResponseEntity<AuthResponse> getMe(org.springframework.security.core.Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()) {
            return ResponseEntity.status(401).body(AuthResponse.builder().status(401).message("Unauthorized").build());
        }
        
        Object principal = authentication.getPrincipal();
        java.util.UUID userId;
        
        if (principal instanceof fit.iuh.se.iamservice.security.CustomUserDetails) {
            userId = ((fit.iuh.se.iamservice.security.CustomUserDetails) principal).getUser().getId();
        } else {
            userId = java.util.UUID.fromString(authentication.getName());
        }
        
        log.info("Received request for user profile. UserID: {}", userId);
        AuthResponse response = authService.getMe(userId);
        return ResponseEntity.status(response.getStatus()).body(response);
    }
}
