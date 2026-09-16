package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.response.EnterpriseOwnerResponse;
import org.springframework.security.core.Authentication;

import java.util.UUID;

public interface EnterpriseOwnershipService {
    EnterpriseOwnerResponse getOwner(UUID enterpriseId, Authentication authentication);
}
