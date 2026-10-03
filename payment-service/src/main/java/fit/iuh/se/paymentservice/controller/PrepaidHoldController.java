package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.PrepaidHoldRequest;
import fit.iuh.se.paymentservice.dto.PrepaidHoldResponse;
import fit.iuh.se.paymentservice.service.PrepaidHoldService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/payments/internal/prepaid-holds")
public class PrepaidHoldController {
    private final PrepaidHoldService service;

    @PostMapping
    public PrepaidHoldResponse hold(@Valid @RequestBody PrepaidHoldRequest request, Authentication authentication) {
        if (authentication == null || authentication.getAuthorities().stream()
                .noneMatch(authority -> "ROLE_INTERNAL".equals(authority.getAuthority()))) {
            throw new AccessDeniedException("Internal service authentication is required.");
        }
        return service.hold(request);
    }
}
