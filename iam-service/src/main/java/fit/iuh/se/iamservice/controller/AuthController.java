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

    @PostMapping("/register")
    public ResponseEntity<AuthResponse> register(@Valid @RequestBody RegisterRequest request) {
        log.info("Received registration request for phone: {}", request.getPhoneNumber());
        AuthResponse response = authService.register(request);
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

    @PostMapping("/role")
    public ResponseEntity<AuthResponse> setRole(@Valid @RequestBody RoleSelectionRequest request, org.springframework.security.core.Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()) {
            return ResponseEntity.status(401).body(AuthResponse.builder().status(401).message("Unauthorized").build());
        }
        
        Object principal = authentication.getPrincipal();
        java.util.UUID userId;
        
        if (principal instanceof fit.iuh.se.iamservice.security.CustomUserDetails) {
            userId = ((fit.iuh.se.iamservice.security.CustomUserDetails) principal).getUser().getId();
        } else {
            // Fallback to parsing from name if it's the subject string
            userId = java.util.UUID.fromString(authentication.getName());
        }
        
        log.info("Received set role request for user: {}", userId);
        AuthResponse response = authService.setRole(request, userId);
        return ResponseEntity.status(response.getStatus()).body(response);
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
