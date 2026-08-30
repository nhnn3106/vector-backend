package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.dto.request.SavedAddressRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.security.CustomUserDetails;
import fit.iuh.se.iamservice.service.SavedAddressService;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.UUID;

/**
 * Sổ địa chỉ (kèm người liên hệ) mà một tài khoản lưu lại để chọn nhanh khi
 * tạo đơn. Cùng namespace /v1/auth với AuthController/AccountController để
 * API Gateway định tuyến sang iam-service mà không cần thêm luật proxy mới.
 */
@RestController
@RequestMapping("/v1/auth/saved-addresses")
public class SavedAddressController {

    private final SavedAddressService savedAddressService;

    public SavedAddressController(SavedAddressService savedAddressService) {
        this.savedAddressService = savedAddressService;
    }

    private UUID currentUserId(Authentication authentication) {
        Object principal = authentication.getPrincipal();
        if (principal instanceof CustomUserDetails customUserDetails) {
            return customUserDetails.getUser().getId();
        }
        return UUID.fromString(authentication.getName());
    }

    @GetMapping
    public ResponseEntity<AuthResponse> list(Authentication authentication) {
        AuthResponse response = savedAddressService.list(currentUserId(authentication));
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping
    public ResponseEntity<AuthResponse> create(Authentication authentication,
                                                @Valid @RequestBody SavedAddressRequest request) {
        AuthResponse response = savedAddressService.create(currentUserId(authentication), request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PutMapping("/{id}")
    public ResponseEntity<AuthResponse> update(Authentication authentication,
                                                @PathVariable UUID id,
                                                @Valid @RequestBody SavedAddressRequest request) {
        AuthResponse response = savedAddressService.update(currentUserId(authentication), id, request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<AuthResponse> delete(Authentication authentication, @PathVariable UUID id) {
        AuthResponse response = savedAddressService.delete(currentUserId(authentication), id);
        return ResponseEntity.status(response.getStatus()).body(response);
    }

    @PostMapping("/{id}/default")
    public ResponseEntity<AuthResponse> setDefault(Authentication authentication, @PathVariable UUID id) {
        AuthResponse response = savedAddressService.setDefault(currentUserId(authentication), id);
        return ResponseEntity.status(response.getStatus()).body(response);
    }
}
