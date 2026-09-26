package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.response.EnterpriseOwnerResponse;
import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.repository.EnterpriseRepository;
import fit.iuh.se.iamservice.service.EnterpriseOwnershipService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.util.UUID;

@Service
@RequiredArgsConstructor
public class EnterpriseOwnershipServiceImpl implements EnterpriseOwnershipService {
    private final EnterpriseRepository enterpriseRepository;

    @Override
    @Transactional(readOnly = true)
    public EnterpriseOwnerResponse getOwner(UUID enterpriseId, Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()
                || authentication instanceof AnonymousAuthenticationToken) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Authentication is required");
        }
        UUID callerId;
        try {
            callerId = UUID.fromString(authentication.getName());
        } catch (IllegalArgumentException exception) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid caller identity");
        }
        boolean canCreateOnBehalf = hasAuthority(authentication, "SUPER_ADMIN")
                || hasAuthority(authentication, "DISPATCHER");
        if (!canCreateOnBehalf && !hasAuthority(authentication, "BUSINESS")) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Enterprise ownership access is denied");
        }
        if (enterpriseId == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enterprise ID is required");
        }

        Enterprise enterprise;
        if (canCreateOnBehalf) {
            enterprise = enterpriseRepository.findById(enterpriseId)
                    .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Enterprise not found"));
        } else {
            // Query the caller's profile so another enterprise's existence is not disclosed.
            enterprise = enterpriseRepository.findByUserId(callerId)
                    .filter(profile -> enterpriseId.equals(profile.getId()))
                    .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN,
                            "Enterprise does not belong to the caller"));
        }
        if (enterprise.getUser() == null || enterprise.getUser().getId() == null) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "Enterprise owner cannot be resolved");
        }
        return new EnterpriseOwnerResponse(enterprise.getId(), enterprise.getUser().getId(),
                enterprise.getVerifyStatus() != null ? enterprise.getVerifyStatus().name() : null);
    }

    private boolean hasAuthority(Authentication authentication, String authority) {
        return authentication.getAuthorities().stream()
                .anyMatch(granted -> authority.equals(granted.getAuthority()));
    }
}
