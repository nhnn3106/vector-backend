package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.dto.request.*;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.security.CustomUserDetails;
import fit.iuh.se.iamservice.service.AuthService;
import jakarta.validation.Valid;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.UUID;

/**
 * Cập nhật hồ sơ tài khoản đang đăng nhập. Cùng namespace /v1/auth với
 * AuthController để API Gateway định tuyến sang iam-service mà không cần
 * thêm luật proxy mới.
 */
@Slf4j
@RestController
@RequestMapping("/v1/auth")
public class AccountController {

    private final AuthService authService;

    public AccountController(AuthService authService) {
        this.authService = authService;
    }

    private UUID currentUserId(Authentication authentication) {
        Object principal = authentication.getPrincipal();
        if (principal instanceof CustomUserDetails customUserDetails) {
            return customUserDetails.getUser().getId();
        }
        return UUID.fromString(authentication.getName());
    }

    @PatchMapping("/profile")
    public ResponseEntity<AuthResponse> updateProfile(Authentication authentication,
                                                        @Valid @RequestBody UpdateProfileRequest request) {
        AuthResponse response = authService.updateProfile(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/change-password")
    public ResponseEntity<AuthResponse> changePassword(Authentication authentication,
                                                         @Valid @RequestBody ChangePasswordRequest request) {
        AuthResponse response = authService.changePassword(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/email/request-change")
    public ResponseEntity<AuthResponse> requestEmailChange(Authentication authentication,
                                                             @Valid @RequestBody RequestEmailChangeRequest request) {
        AuthResponse response = authService.requestEmailChange(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/email/confirm-change")
    public ResponseEntity<AuthResponse> confirmEmailChange(Authentication authentication,
                                                             @Valid @RequestBody ConfirmEmailChangeRequest request) {
        AuthResponse response = authService.confirmEmailChange(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/phone/request-change")
    public ResponseEntity<AuthResponse> requestPhoneChange(Authentication authentication,
                                                             @Valid @RequestBody RequestPhoneChangeRequest request) {
        AuthResponse response = authService.requestPhoneChange(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/phone/confirm-change")
    public ResponseEntity<AuthResponse> confirmPhoneChange(Authentication authentication,
                                                             @Valid @RequestBody FirebasePhoneTokenRequest request) {
        AuthResponse response = authService.confirmPhoneChange(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/phone/confirm-verify")
    public ResponseEntity<AuthResponse> confirmPhoneVerification(Authentication authentication,
                                                                   @Valid @RequestBody FirebasePhoneTokenRequest request) {
        AuthResponse response = authService.confirmPhoneVerification(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/enterprise/resubmit")
    public ResponseEntity<AuthResponse> resubmitEnterprise(Authentication authentication,
                                                           @Valid @RequestBody EnterpriseResubmitRequest request) {
        AuthResponse response = authService.resubmitEnterprise(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PatchMapping("/enterprise/address")
    public ResponseEntity<AuthResponse> updateEnterpriseAddress(Authentication authentication,
                                                                  @Valid @RequestBody UpdateEnterpriseAddressRequest request) {
        AuthResponse response = authService.updateEnterpriseAddress(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }
}
