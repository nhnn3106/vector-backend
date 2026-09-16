package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.service.EnterpriseOwnershipService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
@RequestMapping("/v1/enterprises")
@RequiredArgsConstructor
public class EnterpriseOwnershipController {
    private final EnterpriseOwnershipService enterpriseOwnershipService;

    @GetMapping("/{enterpriseId}/owner")
    public ResponseEntity<AuthResponse> getOwner(
            @PathVariable UUID enterpriseId, Authentication authentication) {
        return ResponseEntity.ok(AuthResponse.builder()
                .status(200)
                .message("Enterprise owner resolved")
                .data(enterpriseOwnershipService.getOwner(enterpriseId, authentication))
                .build());
    }
}
