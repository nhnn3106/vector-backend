package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.dto.request.DriverVehicleDocumentRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.security.CustomUserDetails;
import fit.iuh.se.iamservice.service.DriverDocumentService;
import jakarta.validation.Valid;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * Finalizes a driver's self-declared license/vehicle documents after
 * registration. Runs after login (not during {@code register-driver})
 * because uploading to storage-service requires an access token.
 */
@Slf4j
@RestController
@RequestMapping("/v1/drivers/me")
public class DriverDocumentController {

    private final DriverDocumentService driverDocumentService;

    public DriverDocumentController(DriverDocumentService driverDocumentService) {
        this.driverDocumentService = driverDocumentService;
    }

    @PostMapping("/documents")
    public ResponseEntity<AuthResponse> submitDocuments(
            @Valid @RequestBody DriverVehicleDocumentRequest request,
            Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()) {
            return ResponseEntity.status(401).body(AuthResponse.builder().status(401).message("Unauthorized").build());
        }

        UUID userId = authentication.getPrincipal() instanceof CustomUserDetails customUserDetails
                ? customUserDetails.getUser().getId()
                : UUID.fromString(authentication.getName());

        log.info("Received driver document submission for userId: {}", userId);
        AuthResponse response = driverDocumentService.submitDocuments(userId, request);
        return ResponseEntity.status(response.getStatus()).body(response);
    }
}
