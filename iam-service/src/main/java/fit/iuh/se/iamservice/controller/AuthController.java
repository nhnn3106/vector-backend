package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.dto.request.*;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.service.AuthService;
import jakarta.validation.Valid;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@Slf4j
@RestController
@RequestMapping("/v1/auth")
public class AuthController {

    private final AuthService authService;

    public AuthController(AuthService authService) {
        this.authService = authService;
    }

    @PostMapping("/login")
    public ResponseEntity<AuthResponse> login(@Valid @RequestBody LoginRequest request) {
        log.info("Received login request for user: {}", request.getUsername());
        AuthResponse response = authService.login(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/register/phone")
    public ResponseEntity<AuthResponse> registerByPhone(@Valid @RequestBody PhoneRegisterRequest request) {
        log.info("Received phone registration request for: {}", request.getPhoneNumber());
        AuthResponse response = authService.registerByPhone(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/register/email")
    public ResponseEntity<AuthResponse> registerByEmail(@Valid @RequestBody EmailRegisterRequest request) {
        log.info("Received email registration request for: {}", request.getEmail());
        AuthResponse response = authService.registerByEmail(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/verify-otp/phone")
    public ResponseEntity<AuthResponse> verifyPhoneOtp(@Valid @RequestBody OtpVerifyRequest request) {
        log.info("Received phone OTP verification request for: {}", request.getTarget());
        AuthResponse response = authService.verifyPhoneOtpAndRegister(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/verify-otp/email")
    public ResponseEntity<AuthResponse> verifyEmailOtp(@Valid @RequestBody OtpVerifyRequest request) {
        log.info("Received email OTP verification request for: {}", request.getTarget());
        AuthResponse response = authService.verifyEmailOtp(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/social")
    public ResponseEntity<AuthResponse> socialLogin(@Valid @RequestBody SocialLoginRequest request) {
        log.info("Received social login request provider: {}", request.getProvider());
        AuthResponse response = authService.socialLogin(request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }
}
