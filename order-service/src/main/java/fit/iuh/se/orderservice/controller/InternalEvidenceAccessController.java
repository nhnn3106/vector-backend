package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.service.EvidenceAccessService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Arrays;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

@RestController
@RequestMapping("/api/v1/orders/internal/evidence-access")
@RequiredArgsConstructor
public class InternalEvidenceAccessController {

    private final EvidenceAccessService evidenceAccessService;

    @GetMapping
    public ResponseEntity<Map<String, Boolean>> canView(
            @RequestParam String fileUrl,
            @RequestParam UUID userId,
            @RequestParam(defaultValue = "") String roles,
            Authentication authentication) {
        boolean internal = authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> "ROLE_INTERNAL".equals(authority.getAuthority()));
        if (!internal) {
            throw new AccessDeniedException("Internal service authentication is required.");
        }
        Set<String> roleSet = Arrays.stream(roles.split(","))
                .map(String::trim)
                .filter(role -> !role.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
        return ResponseEntity.ok(Map.of("authorized", evidenceAccessService.canView(fileUrl, userId, roleSet)));
    }
}
