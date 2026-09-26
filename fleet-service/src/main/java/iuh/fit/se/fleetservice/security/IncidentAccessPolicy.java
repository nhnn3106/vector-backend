package iuh.fit.se.fleetservice.security;

import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Component;

import java.util.Set;
import java.util.UUID;

@Component
@RequiredArgsConstructor
public class IncidentAccessPolicy {

    private static final Set<String> OPERATOR_ROLES = Set.of(
            "ROLE_SUPER_ADMIN", "ROLE_ADMIN", "ROLE_DISPATCHER", "ROLE_INTERNAL");

    private final DriversRepository driversRepository;

    public void requireOperator(Authentication authentication) {
        if (!isOperator(authentication)) {
            throw new AccessDeniedException("Operator role is required.");
        }
    }

    public void requireOwnedDriverOrOperator(Authentication authentication, UUID driverId) {
        if (isOperator(authentication)) {
            return;
        }
        requireOwnedDriver(authentication, driverId);
    }

    public void requireOwnedDriver(Authentication authentication, UUID driverId) {
        if (authentication == null || !hasRole(authentication, "ROLE_DRIVER")) {
            throw new AccessDeniedException("Driver role is required.");
        }

        UUID userId;
        try {
            userId = UUID.fromString(authentication.getName());
        } catch (IllegalArgumentException exception) {
            throw new AccessDeniedException("Authenticated user is invalid.");
        }

        Drivers driver = driversRepository.findByUserId(userId)
                .orElseThrow(() -> new AccessDeniedException("Driver profile was not found."));
        if (!driver.getId().equals(driverId)) {
            throw new AccessDeniedException("The incident belongs to another driver.");
        }
    }

    private boolean isOperator(Authentication authentication) {
        return authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> OPERATOR_ROLES.contains(authority.getAuthority()));
    }

    private boolean hasRole(Authentication authentication, String role) {
        return authentication.getAuthorities().stream()
                .anyMatch(authority -> role.equals(authority.getAuthority()));
    }
}
